// Package redact replaces secrets in model API requests with placeholders and
// restores them in responses.
package redact

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"

	lru "github.com/hashicorp/golang-lru/v2"

	"secretguard/detect"
)

// Detector finds secrets in one string value.
type Detector interface {
	Detect(text string) []detect.Finding
	MinLength() int
}

// Config configures a Redactor.
type Config struct {
	// Key makes placeholders unguessable. Keep it stable: a new key changes every
	// placeholder, and the upstream prompt cache misses once.
	Key      []byte
	Detector Detector
	// MaxBodyBytes protects memory. Larger requests fail with ErrTooLarge.
	MaxBodyBytes int
	// CacheEntries is the number of string values whose findings are kept, so
	// that history sent again is not scanned again.
	CacheEntries int
	// MaxScopes and MaxValuesPerScope bound the values kept for restore.
	MaxScopes         int
	MaxValuesPerScope int
}

// Redactor is safe for concurrent use.
type Redactor struct {
	config Config
	cache  *lru.Cache[[sha256.Size]byte, []detect.Finding]
	vault  *vault
}

// New returns a Redactor.
func New(config Config) (*Redactor, error) {
	if len(config.Key) < 32 {
		return nil, errors.New("key must be at least 32 bytes")
	}
	if config.Detector == nil {
		return nil, errors.New("detector is required")
	}
	if config.MaxBodyBytes <= 0 {
		config.MaxBodyBytes = 64 << 20
	}
	if config.CacheEntries <= 0 {
		config.CacheEntries = 200_000
	}
	if config.MaxScopes <= 0 {
		config.MaxScopes = 256
	}
	if config.MaxValuesPerScope <= 0 {
		config.MaxValuesPerScope = 20_000
	}
	cache, err := lru.New[[sha256.Size]byte, []detect.Finding](config.CacheEntries)
	if err != nil {
		return nil, err
	}
	vault, err := newVault(config.Key, config.MaxScopes, config.MaxValuesPerScope)
	if err != nil {
		return nil, err
	}
	return &Redactor{config: config, cache: cache, vault: vault}, nil
}

// RequestResult describes one redacted request.
type RequestResult struct {
	Body []byte
	// Replaced counts the string values that changed.
	Replaced int
	// Findings counts the distinct secrets the detectors found in this request.
	Findings int
	// Rules counts the findings per rule ID.
	Rules map[string]int
	// OpaqueExposures counts opaque values, such as thinking text, that contain
	// a known secret. They cannot change without breaking a signature, so they
	// go upstream unchanged. Usually they come from history sent before this
	// gateway was in place.
	OpaqueExposures int
}

// RedactRequest replaces every known secret in body. scope separates callers:
// placeholders and stored values of one scope never reach another.
func (r *Redactor) RedactRequest(scope string, body []byte) (result RequestResult, err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			result, err = RequestResult{}, fmt.Errorf("%w: %v", ErrInternal, recovered)
		}
	}()
	if len(body) > r.config.MaxBodyBytes {
		return RequestResult{}, fmt.Errorf("%w: %d bytes, limit %d", ErrTooLarge, len(body), r.config.MaxBodyBytes)
	}
	document, err := parseDocument(body)
	if err != nil {
		return RequestResult{}, err
	}
	seen := map[string]string{}
	for _, item := range document.leaves {
		if item.opaque {
			continue
		}
		for _, finding := range r.findings(item.value) {
			if existing, ok := seen[finding.Value]; !ok || finding.Rule < existing {
				seen[finding.Value] = finding.Rule
			}
		}
	}
	values := make([]string, 0, len(seen))
	rules := map[string]int{}
	for value, rule := range seen {
		values = append(values, value)
		rules[rule]++
	}
	matcher, ok := r.vault.scope(scope).add(r.config.Key, scope, values)
	if !ok {
		return RequestResult{}, fmt.Errorf("%w: %d secrets in one request", ErrCapacity, len(values))
	}
	redacted, replaced, err := document.rewrite(func(value string) (string, bool) {
		out, count := matcher.replace(value)
		return out, count > 0
	})
	if err != nil {
		return RequestResult{}, fmt.Errorf("%w: %v", ErrInternal, err)
	}
	exposures := 0
	for _, item := range document.leaves {
		if item.opaque && len(item.value) >= r.config.Detector.MinLength() {
			if _, count := matcher.replace(item.value); count > 0 {
				exposures++
			}
		}
	}
	return RequestResult{Body: redacted, Replaced: replaced, Findings: len(values), Rules: rules, OpaqueExposures: exposures}, nil
}

func (r *Redactor) findings(value string) []detect.Finding {
	if len(value) < r.config.Detector.MinLength() {
		return nil
	}
	key := sha256.Sum256([]byte(value))
	if cached, ok := r.cache.Get(key); ok {
		return cached
	}
	found := r.config.Detector.Detect(value)
	r.cache.Add(key, found)
	return found
}

// RestoreResult describes one restored response.
type RestoreResult struct {
	Body []byte
	// Restored counts placeholders put back. Unknown counts placeholders with no
	// stored value, for example after a restart or one the model changed.
	Restored, Unknown int
}

// RestoreResponse puts the secrets of scope back into a JSON response. Opaque
// values, such as thinking text, keep their placeholders.
func (r *Redactor) RestoreResponse(scope string, body []byte) (result RestoreResult, err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			result, err = RestoreResult{Body: body}, fmt.Errorf("%w: %v", ErrInternal, recovered)
		}
	}()
	if !strings.Contains(string(body), placeholderPrefix) {
		return RestoreResult{Body: body}, nil
	}
	document, err := parseDocument(body)
	if err != nil {
		return RestoreResult{Body: body}, err
	}
	vault := r.vault.scope(scope)
	restored, unknown := 0, 0
	out, _, err := document.rewrite(func(value string) (string, bool) {
		replaced, done, missing := r.restoreValue(vault, value)
		restored += done
		unknown += missing
		return replaced, done > 0
	})
	if err != nil {
		return RestoreResult{Body: body}, fmt.Errorf("%w: %v", ErrInternal, err)
	}
	return RestoreResult{Body: out, Restored: restored, Unknown: unknown}, nil
}

// restoreValue restores one string. A string that holds JSON, such as tool call
// arguments, is restored value by value, so a secret with quotes or line breaks
// is escaped and the inner JSON stays valid.
func (r *Redactor) restoreValue(vault *scopeVault, value string) (string, int, int) {
	if !strings.Contains(value, placeholderPrefix) {
		return value, 0, 0
	}
	trimmed := strings.TrimSpace(value)
	if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
		if inner, err := parseDocument([]byte(value)); err == nil {
			restored, unknown := 0, 0
			out, _, err := inner.rewrite(func(innerValue string) (string, bool) {
				replaced, done, missing := r.restoreValue(vault, innerValue)
				restored += done
				unknown += missing
				return replaced, done > 0
			})
			if err == nil {
				return string(out), restored, unknown
			}
		}
	}
	return restoreText(vault, value)
}

// RestoreText puts the secrets of scope back into plain text, such as one
// streamed text delta.
func (r *Redactor) RestoreText(scope, text string) (string, int, int) {
	if !strings.Contains(text, placeholderPrefix) {
		return text, 0, 0
	}
	return restoreText(r.vault.scope(scope), text)
}

func restoreText(vault *scopeVault, text string) (string, int, int) {
	restored, unknown := 0, 0
	out := PlaceholderPattern.ReplaceAllStringFunc(text, func(placeholder string) string {
		if value, ok := vault.lookup(placeholder); ok {
			restored++
			return value
		}
		unknown++
		return placeholder
	})
	return out, restored, unknown
}
