// Package gateway connects the redactor to the CLIProxyAPI plugin interface. It
// keeps the mapping of each request from the request hooks to the completion
// hook, and turns every failure into a blocked request.
package gateway

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"
	"gopkg.in/yaml.v3"

	"secretguard/detect"
	"secretguard/redact"
)

// Config is the plugin configuration under plugins.configs.secretguard.
type Config struct {
	// KeyFile holds the placeholder key as hex, 64 characters or more. Mount it
	// as a file. An environment variable would show in /proc and child processes.
	// Without it, the plugin makes its own key under the CLIProxyAPI plugin
	// directory, see loadKey.
	KeyFile string `yaml:"key_file"`
	// MaxBodyBytes defaults to redact.DefaultMaxBodyBytes.
	MaxBodyBytes int `yaml:"max_body_bytes"`
	// MinLength drops shorter findings. It defaults to redact.DefaultMinLength.
	MinLength int `yaml:"min_length"`
	// Allow lists regular expressions for values that are never replaced.
	Allow []string `yaml:"allow"`
	// DisabledRules lists gitleaks or built-in rule IDs to turn off.
	DisabledRules []string `yaml:"disabled_rules"`
	// ExtraRules adds rules in gitleaks terms.
	ExtraRules []detect.Rule `yaml:"extra_rules"`
	// ScanCacheEntries is the number of string values whose scan result is kept.
	ScanCacheEntries int `yaml:"scan_cache_entries"`
	// MemoryLimitMiB is a soft limit for the plugin's own Go heap. Above it the
	// plugin collects garbage more often. It defaults to 256.
	MemoryLimitMiB int `yaml:"memory_limit_mib"`
	// RequestTTLSeconds drops the mapping of a request that has seen no hook for
	// this long and got no completion. It defaults to one hour.
	RequestTTLSeconds int `yaml:"request_ttl_seconds"`
}

const defaultRequestTTL = time.Hour

// Gateway is safe for concurrent use.
type Gateway struct {
	mu       sync.Mutex
	redactor *redact.Redactor
	// setupError blocks every request while the configuration is broken, so a
	// missing key never lets secrets pass.
	setupError error
	ttl        time.Duration
	requests   map[string]*request
	lastSweep  time.Time
	now        func() time.Time
}

type request struct {
	mapping *redact.Mapping
	stream  *redact.StreamRestorer
	seen    time.Time
}

// New returns a gateway that blocks every request until Configure succeeds.
func New() *Gateway {
	return &Gateway{
		setupError: errors.New("the plugin has no configuration yet"),
		ttl:        defaultRequestTTL,
		requests:   map[string]*request{},
		now:        time.Now,
	}
}

// Configure applies the plugin configuration. A broken configuration does not
// fail registration: CLIProxyAPI would then run without the plugin and send
// secrets upstream. Instead the gateway blocks requests and says why.
func (g *Gateway) Configure(raw []byte) error {
	redactor, ttl, err := build(raw)
	g.mu.Lock()
	defer g.mu.Unlock()
	if err != nil {
		g.setupError = err
		return err
	}
	// Mappings of requests in flight stay valid: they hold their own values.
	g.redactor, g.ttl, g.setupError = redactor, ttl, nil
	return nil
}

func build(raw []byte) (*redact.Redactor, time.Duration, error) {
	var config Config
	if err := yaml.Unmarshal(raw, &config); err != nil {
		return nil, 0, fmt.Errorf("configuration is not valid YAML: %w", err)
	}
	key, err := loadKey(config.KeyFile)
	if err != nil {
		return nil, 0, err
	}
	detector, err := redact.NewDetector(detect.Options{
		MinLength:     config.MinLength,
		Allow:         config.Allow,
		DisabledRules: config.DisabledRules,
		ExtraRules:    config.ExtraRules,
	})
	if err != nil {
		return nil, 0, fmt.Errorf("detector configuration: %w", err)
	}
	redactor, err := redact.New(redact.Config{
		Key:          key,
		Detector:     detector,
		MaxBodyBytes: config.MaxBodyBytes,
		CacheEntries: config.ScanCacheEntries,
	})
	if err != nil {
		return nil, 0, err
	}
	limit := 256
	if config.MemoryLimitMiB > 0 {
		limit = config.MemoryLimitMiB
	}
	debug.SetMemoryLimit(int64(limit) << 20)
	ttl := defaultRequestTTL
	if config.RequestTTLSeconds > 0 {
		ttl = time.Duration(config.RequestTTLSeconds) * time.Second
	}
	return redactor, ttl, nil
}

func readKey(path string) ([]byte, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("key_file is not set")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		// The error names the path only, never file content.
		return nil, fmt.Errorf("cannot read key_file %s: %w", path, errors.Unwrap(err))
	}
	text := strings.TrimSpace(string(raw))
	if len(text) < 64 {
		return nil, fmt.Errorf("key_file %s must hold 64 or more hex characters", path)
	}
	key, err := hex.DecodeString(text)
	if err != nil {
		return nil, fmt.Errorf("key_file %s is not hex", path)
	}
	return key, nil
}

func (g *Gateway) current() (*redact.Redactor, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.redactor, g.setupError
}

// InterceptRequest redacts a request body. CLIProxyAPI calls it before and after
// credential selection, and again for each turn on a WebSocket session.
func (g *Gateway) InterceptRequest(req pluginapi.RequestInterceptRequest) (response pluginapi.RequestInterceptResponse) {
	defer func() {
		if recovered := recover(); recovered != nil {
			response = Block(req.SourceFormat, fmt.Errorf("%w: %v", redact.ErrInternal, recovered))
		}
	}()
	redactor, setupError := g.current()
	if setupError != nil {
		return Block(req.SourceFormat, fmt.Errorf("%w: secretguard is not configured: %v", redact.ErrInternal, setupError))
	}
	body := bytes.TrimSpace(req.Body)
	// Only JSON bodies carry prompts to a model API. Multipart uploads, such as
	// audio for transcription, pass unchanged.
	if len(body) == 0 || (body[0] != '{' && body[0] != '[') {
		return pluginapi.RequestInterceptResponse{}
	}
	result, err := redactor.RedactRequest(scope(req), req.Body)
	if err != nil {
		return Block(req.SourceFormat, err)
	}
	if err := g.remember(req.RequestID, result.Mapping); err != nil {
		return Block(req.SourceFormat, err)
	}
	defer releaseMemory(len(req.Body))
	if len(result.Edits) == 0 {
		return pluginapi.RequestInterceptResponse{}
	}
	edits := make([]pluginapi.RequestBodyEdit, len(result.Edits))
	for i, item := range result.Edits {
		edits[i] = pluginapi.RequestBodyEdit{Start: item.Start, End: item.End, Replacement: string(item.Text)}
	}
	// Edits, not the whole body: the host would copy a full body several times.
	return pluginapi.RequestInterceptResponse{BodyEdits: edits}
}

// scope separates callers, so their placeholders differ.
func scope(req pluginapi.RequestInterceptRequest) string {
	if req.CallerScope != "" {
		return req.CallerScope
	}
	if value, ok := req.Metadata[pluginapi.CallerScopeMetadataKey].(string); ok {
		return value
	}
	return ""
}

func (g *Gateway) remember(requestID string, mapping *redact.Mapping) error {
	if requestID == "" || mapping.Len() == 0 {
		return nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	g.sweep(now)
	entry := g.requests[requestID]
	if entry == nil {
		entry = &request{mapping: mapping, stream: redact.NewStreamRestorer()}
		g.requests[requestID] = entry
	} else {
		merged, err := entry.mapping.Merge(mapping)
		if err != nil {
			return err
		}
		entry.mapping = merged
	}
	entry.seen = now
	return nil
}

// sweep drops requests that got no completion, at most once a minute.
func (g *Gateway) sweep(now time.Time) {
	if now.Sub(g.lastSweep) < time.Minute {
		return
	}
	g.lastSweep = now
	for id, entry := range g.requests {
		if now.Sub(entry.seen) > g.ttl {
			delete(g.requests, id)
		}
	}
}

func (g *Gateway) lookup(requestID string) *request {
	g.mu.Lock()
	defer g.mu.Unlock()
	entry := g.requests[requestID]
	if entry != nil {
		entry.seen = g.now()
	}
	return entry
}

// InterceptResponse restores a non-streamed response. On any failure the client
// gets placeholders: never more than the model wrote.
func (g *Gateway) InterceptResponse(req pluginapi.ResponseInterceptRequest) (response pluginapi.ResponseInterceptResponse) {
	defer func() {
		if recover() != nil {
			response = pluginapi.ResponseInterceptResponse{}
		}
	}()
	if req.Kind != "" && req.Kind != pluginapi.ResponseInterceptKindExecution {
		return pluginapi.ResponseInterceptResponse{}
	}
	entry := g.lookup(req.RequestID)
	if entry == nil {
		return pluginapi.ResponseInterceptResponse{}
	}
	result, err := entry.mapping.RestoreJSON(req.Body)
	if err != nil || result.Restored == 0 {
		return pluginapi.ResponseInterceptResponse{}
	}
	return pluginapi.ResponseInterceptResponse{Body: result.Body}
}

// InterceptStreamChunk restores one chunk of a streamed response.
func (g *Gateway) InterceptStreamChunk(req pluginapi.StreamChunkInterceptRequest) (response pluginapi.StreamChunkInterceptResponse) {
	defer func() {
		if recover() != nil {
			response = pluginapi.StreamChunkInterceptResponse{}
		}
	}()
	if req.ChunkIndex == pluginapi.StreamChunkHeaderInitIndex || len(req.Body) == 0 {
		return pluginapi.StreamChunkInterceptResponse{}
	}
	entry := g.lookup(req.RequestID)
	if entry == nil {
		return pluginapi.StreamChunkInterceptResponse{}
	}
	g.mu.Lock()
	mapping := entry.mapping
	g.mu.Unlock()
	out, changed := entry.stream.Chunk(mapping, req.Body)
	if !changed || len(out) == 0 {
		return pluginapi.StreamChunkInterceptResponse{}
	}
	return pluginapi.StreamChunkInterceptResponse{Body: out}
}

// Complete forgets the request. Its secrets are not kept after this.
func (g *Gateway) Complete(completion pluginapi.RequestCompletion) {
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.requests, completion.RequestID)
}

// Reset forgets all requests, for plugin shutdown.
func (g *Gateway) Reset() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.requests = map[string]*request{}
}

// Pending returns the number of requests whose mapping is kept.
func (g *Gateway) Pending() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.requests)
}

// largeRequest is the body size after which the plugin hands freed memory back
// to the system. The plugin runs its own Go runtime inside CLIProxyAPI, and the
// container memory limit counts pages it keeps after a large request.
const largeRequest = 8 << 20

var releasing atomic.Bool

func releaseMemory(size int) {
	if size < largeRequest || !releasing.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer releasing.Store(false)
		debug.FreeOSMemory()
	}()
}

// Block returns a response that ends the request with an error the client can
// read, in the client's API format.
func Block(format string, err error) pluginapi.RequestInterceptResponse {
	failure := redact.NewFailure(format, err)
	return pluginapi.RequestInterceptResponse{
		Terminate:       true,
		StatusCode:      failure.Status,
		ResponseHeaders: http.Header{"Content-Type": {"application/json"}},
		ResponseBody:    failure.Body,
	}
}
