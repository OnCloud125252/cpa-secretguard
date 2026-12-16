// Package redact replaces secrets in model API requests with placeholders and
// restores them in responses.
package redact

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"unsafe"

	lru "github.com/hashicorp/golang-lru/v2"

	"secretguard/detect"
)

// DefaultMaxBodyBytes is above the largest request any supported provider
// accepts (2026-12: Anthropic Messages 128 MB, Vertex AI generateContent
// 500 MiB, OpenAI 512 MB with images), so the gateway does not reject a request
// the provider would take. It only stops a runaway body. The memory limit of
// the host process is the real bound: scanning holds about three copies of the
// body.
const DefaultMaxBodyBytes = 1 << 30

// DefaultCacheEntries is the default number of string values whose scan
// result is kept.
const DefaultCacheEntries = 200_000

// Detector finds secrets in one string value. Inspect also returns the values
// that a rule found but that the allow list or the length limit drops.
type Detector interface {
	Detect(text string) []detect.Finding
	Inspect(text string) ([]detect.Finding, []detect.Miss)
	MinLength() int
}

// Config configures a Redactor.
type Config struct {
	// Key makes placeholders unguessable. Keep it stable: a new key changes every
	// placeholder, and the upstream prompt cache misses once.
	Key      []byte
	Detector Detector
	// MaxBodyBytes defaults to DefaultMaxBodyBytes. Larger requests fail with
	// ErrTooLarge.
	MaxBodyBytes int
	// CacheEntries is the number of string values whose scan result is kept, so
	// that history sent again is not scanned again.
	CacheEntries int
	// Watch, when set, makes each result list the values that are not
	// replaced: the near misses of Detector, and the values of Watch. It costs
	// a second scan of each new string value.
	Watch *detect.Watch
}

// span is a cached finding. It stores offsets, not the value, so the cache never
// holds a secret after the request that carried it is done. A span with a
// reason is a value that is not replaced, see detect.Miss.
type span struct {
	start, end int
	rule       string
	reason     string
}

// The memory of the scan cache: an entry with its key, list element and map
// slot, measured on amd64 and arm64 with 200,000 entries, and each span that
// its value can hold. The strings of a span are shared with the detector.
const (
	cacheEntryBytes = 176
	cacheSpanBytes  = int(unsafe.Sizeof(span{}))
)

// Redactor is safe for concurrent use. It keeps no secret between requests.
type Redactor struct {
	config Config
	cache  *lru.Cache[[sha256.Size]byte, []span]
	// ids returns the short and long placeholder of a value. Tests replace it to
	// force collisions.
	ids         func(scope, value string) (short, long string)
	cacheHits   atomic.Uint64
	cacheMisses atomic.Uint64
	// spanBytes is the memory of the span slices in the cache.
	spanBytes atomic.Int64
}

// CacheStats describes the scan cache. Bytes estimates its memory.
type CacheStats struct {
	Entries, Capacity int
	Hits, Misses      uint64
	Bytes             uint64
}

// CacheStats returns the size and the lookups of the scan cache.
func (r *Redactor) CacheStats() CacheStats {
	entries := r.cache.Len()
	return CacheStats{
		Entries:  entries,
		Capacity: r.config.CacheEntries,
		Hits:     r.cacheHits.Load(),
		Misses:   r.cacheMisses.Load(),
		Bytes:    uint64(entries*cacheEntryBytes) + uint64(max(0, r.spanBytes.Load())),
	}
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
		config.MaxBodyBytes = DefaultMaxBodyBytes
	}
	if config.CacheEntries <= 0 {
		config.CacheEntries = DefaultCacheEntries
	}
	redactor := &Redactor{config: config}
	cache, err := lru.NewWithEvict(config.CacheEntries, func(_ [sha256.Size]byte, spans []span) {
		redactor.spanBytes.Add(-int64(cap(spans) * cacheSpanBytes))
	})
	if err != nil {
		return nil, err
	}
	redactor.cache = cache
	redactor.ids = func(scope, value string) (string, string) {
		return placeholderIDs(config.Key, scope, value)
	}
	return redactor, nil
}

// RequestResult describes one redacted request.
type RequestResult struct {
	// Edits turn the request into the redacted request. They are small: each
	// covers one secret, so the host does not copy the whole body back.
	Edits []Edit
	// Mapping restores the response to this request. Drop it when the response
	// is complete.
	Mapping *Mapping
	// Replaced counts the string values that changed.
	Replaced int
	// Rules counts the distinct secrets per rule ID.
	Rules map[string]int
	// OpaqueExposures counts opaque values, such as thinking text, that contain
	// a secret of this request. They cannot change without breaking a signature,
	// so they go upstream unchanged. Usually they come from history sent before
	// this gateway was in place.
	OpaqueExposures int
	// Secrets lists each distinct secret of the request. It holds the values:
	// drop it with the request.
	Secrets []Secret
}

// Secret is one distinct secret of a request.
type Secret struct {
	Value string
	Rule  string
	// Placeholder is the placeholder that went upstream. ID is the long
	// placeholder, which names the value of this caller in every request.
	Placeholder string
	ID          string
	// ExposedIn lists the opaque fields of the request that held this secret,
	// such as thinking or reasoning_content, sorted. Those fields go upstream
	// unchanged, so the secret did too.
	ExposedIn []string
	// Reason is empty for a replaced secret. For a value that went upstream
	// unchanged because no rule replaces it, it is a detect.Miss reason, and
	// Placeholder is empty.
	Reason string
	// Context is the key name before the value, such as DB_PASSWORD, or empty.
	Context string
}

// RedactRequest replaces every secret in body. A secret found in one field is
// replaced in every field. scope identifies the caller: it is part of each
// placeholder, so callers cannot compare placeholders to learn whether another
// caller sent the same value.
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
	rules := map[string]string{}
	contexts := map[string]string{}
	missed := map[string]span{}
	for _, item := range document.leaves {
		if item.opaque {
			continue
		}
		for _, found := range r.findings(item.value) {
			value := item.value[found.start:found.end]
			if _, ok := contexts[value]; !ok && r.config.Watch != nil {
				contexts[value] = keyBefore(item.value, found.start)
			}
			if found.reason != "" {
				if existing, ok := missed[value]; !ok || found.rule < existing.rule {
					missed[value] = found
				}
				continue
			}
			if existing, ok := rules[value]; !ok || found.rule < existing {
				rules[value] = found.rule
			}
		}
	}
	assigned, mapping, err := r.assign(scope, rules)
	if err != nil {
		return RequestResult{}, err
	}
	placeholders := make(map[string]string, len(assigned))
	for value, ids := range assigned {
		placeholders[value] = ids.placeholder
	}
	ruleCounts := map[string]int{}
	for _, rule := range rules {
		ruleCounts[rule]++
	}
	var matcher *matcher
	var edits []Edit
	replaced, exposures := 0, 0
	exposed := map[string]map[string]bool{}
	if len(placeholders) > 0 {
		matcher = newMatcher(placeholders)
		edits, replaced, err = document.secretEdits(matcher)
		if err != nil {
			return RequestResult{}, fmt.Errorf("%w: %v", ErrInternal, err)
		}
		for _, item := range document.leaves {
			if !item.opaque || item.binary || item.end-item.start < r.config.Detector.MinLength() {
				continue
			}
			spans := matcher.spans(document.text(item))
			if len(spans) > 0 {
				exposures++
			}
			for _, found := range spans {
				value := matcher.values[found.index]
				if exposed[value] == nil {
					exposed[value] = map[string]bool{}
				}
				exposed[value][item.field] = true
			}
		}
	}
	secrets := make([]Secret, 0, len(rules)+len(missed))
	for value, rule := range rules {
		ids := assigned[value]
		var fields []string
		for field := range exposed[value] {
			fields = append(fields, field)
		}
		slices.Sort(fields)
		secrets = append(secrets, Secret{Value: value, Rule: rule, Placeholder: ids.placeholder, ID: ids.long, ExposedIn: fields, Context: contexts[value]})
	}
	for value, miss := range missed {
		// A value inside a replaced secret, or around one, went upstream with a
		// placeholder in it: it is not a value that went unchanged.
		if _, ok := rules[value]; ok || overlapsAny(value, rules) {
			continue
		}
		_, long := r.ids(scope, value)
		secrets = append(secrets, Secret{Value: value, Rule: miss.rule, ID: long, Reason: miss.reason, Context: contexts[value]})
	}
	return RequestResult{Edits: edits, Mapping: mapping, Replaced: replaced, Rules: ruleCounts, OpaqueExposures: exposures, Secrets: secrets}, nil
}

// overlapsAny tells whether value holds one of the secrets, or is part of one.
func overlapsAny(value string, secrets map[string]string) bool {
	for secret := range secrets {
		if strings.Contains(value, secret) || strings.Contains(secret, value) {
			return true
		}
	}
	return false
}

// keyPattern matches a key name and its separator at the end of the text
// before a value, as in DB_PASSWORD=, "api_key": or Authorization: Bearer.
var keyPattern = regexp.MustCompile(`([A-Za-z_][A-Za-z0-9_.-]{0,63})["']?\s*[:=]\s*(?:[Bb]earer\s+)?["']?$`)

// maxContext is the longest key name that a result keeps, in bytes.
const maxContext = 32

// keyBefore returns the key name just before start in text, or "". A name
// after :// is the user of a URL, not a key, so it is left out.
func keyBefore(text string, start int) string {
	window := text[max(0, start-96):start]
	match := keyPattern.FindStringSubmatchIndex(window)
	if match == nil {
		return ""
	}
	if strings.HasSuffix(window[:match[2]], "//") {
		return ""
	}
	key := window[match[2]:match[3]]
	if len(key) > maxContext {
		key = key[len(key)-maxContext:]
	}
	// A new string: a substring would keep the whole text in memory.
	return strings.Clone(key)
}

// assignment is the placeholder of one value in a request, and its long form.
type assignment struct {
	placeholder, long string
}

// assign gives each value its placeholder. A value gets the short placeholder
// unless another value of this request has the same short ID. Then all values
// with that short ID get their long placeholder, whatever the order, so the
// result stays deterministic. Placeholders already in the request body are
// treated as the same value: a different value would match with a chance of
// about 1 in 2^40, while the same value is common, because thinking text keeps
// the placeholders of earlier answers.
func (r *Redactor) assign(scope string, rules map[string]string) (map[string]assignment, *Mapping, error) {
	type ids struct{ short, long string }
	byValue := make(map[string]ids, len(rules))
	shortCount := map[string]int{}
	for value := range rules {
		short, long := r.ids(scope, value)
		byValue[value] = ids{short, long}
		shortCount[short]++
	}
	assigned := make(map[string]assignment, len(rules))
	mapping := &Mapping{tokens: make(map[string]string, 2*len(rules))}
	for value, id := range byValue {
		if existing, ok := mapping.tokens[id.long]; ok && existing != value {
			return nil, nil, fmt.Errorf("%w: two secrets share a %d-character placeholder ID", ErrInternal, longIDLen)
		}
		// The long form always restores, also when an earlier request used it.
		mapping.tokens[id.long] = value
		placeholder := id.long
		if shortCount[id.short] == 1 {
			placeholder = id.short
			mapping.tokens[id.short] = value
		}
		assigned[value] = assignment{placeholder: placeholder, long: id.long}
	}
	return assigned, mapping, nil
}

// Apply returns the redacted request.
func (result RequestResult) Apply(body []byte) []byte {
	return ApplyEdits(body, result.Edits)
}

// findings returns the secrets in one string value as offsets into it.
func (r *Redactor) findings(value string) []span {
	// With the watch, a short value can hold a value that is too short.
	if r.config.Watch == nil && len(value) < r.config.Detector.MinLength() {
		return nil
	}
	key := sha256.Sum256([]byte(value))
	if cached, ok := r.cache.Get(key); ok {
		r.cacheHits.Add(1)
		return cached
	}
	r.cacheMisses.Add(1)
	var spans []span
	add := func(found detect.Finding, reason string) {
		// Every occurrence is replaced later, so the first one is enough.
		if start := strings.Index(value, found.Value); start >= 0 {
			spans = append(spans, span{start: start, end: start + len(found.Value), rule: found.Rule, reason: reason})
		}
	}
	if r.config.Watch == nil {
		for _, found := range r.config.Detector.Detect(value) {
			add(found, "")
		}
	} else {
		found, misses := r.config.Detector.Inspect(value)
		replaced := map[string]bool{}
		for _, finding := range found {
			add(finding, "")
			replaced[finding.Value] = true
		}
		for _, miss := range misses {
			// An allow rule says that the value is not a secret, so it is
			// not listed.
			if miss.Reason != detect.MissAllowed {
				add(miss.Finding, miss.Reason)
			}
		}
		for _, miss := range r.config.Watch.Detect(value) {
			if !replaced[miss.Value] {
				add(miss.Finding, miss.Reason)
			}
		}
	}
	// Another request can scan the same value at the same time. Only the
	// first one adds it, so the memory count stays right.
	if found, _ := r.cache.ContainsOrAdd(key, spans); !found {
		r.spanBytes.Add(int64(cap(spans) * cacheSpanBytes))
	}
	return spans
}
