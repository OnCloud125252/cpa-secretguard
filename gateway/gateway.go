// Package gateway connects the redactor to the CLIProxyAPI plugin interface. It
// keeps the mapping of each request from the request hooks to the completion
// hook, turns every failure into a blocked request, and counts what it does
// for the status page.
package gateway

import (
	"bytes"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"runtime/metrics"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"

	"secretguard/detect"
	"secretguard/notify"
	"secretguard/recent"
	"secretguard/redact"
	"secretguard/runs"

	stats "secretguard/metrics"
)

const (
	// sampleInterval is how often the plugin samples its memory.
	sampleInterval = 5 * time.Second
	// checkpointInterval is how often the plugin saves its open requests, so a
	// stop without a shutdown can tell how many requests it cut.
	checkpointInterval = 10 * time.Second
	// cancelWindow: CLIProxyAPI closes the connections of open requests before
	// it stops the plugin, so requests that ended as canceled just before the
	// stop count as cut by the stop.
	cancelWindow = 10 * time.Second
)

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
	config     configState
	cancels    []cancel
	// dataBytes is the live heap of the plugin's own data, mainly the compiled
	// rules, measured when the settings change. See measureData.
	dataBytes uint64

	metrics   *stats.Recorder
	startedAt time.Time
	// recent is the list of recent secrets, off unless the settings turn it
	// on.
	recent *recent.Store
	// notifier sends events to the webhooks, and alerts finds the events.
	notifier *notify.Notifier
	alerts   *alerts

	lifecycle sync.Mutex
	runs      *runs.Store
	runsError error
	stopLoop  chan struct{}
	loopDone  chan struct{}
}

// configState describes the last configuration that CLIProxyAPI sent.
type configState struct {
	generation uint64
	appliedAt  time.Time
	key        KeyInfo
	// effective is nil while the configuration is broken: the plugin then uses
	// no settings and blocks every request.
	effective *Effective
	// rules are the replace rules of the configuration, nil while it is
	// broken.
	rules []detect.RuleInfo
}

// request is one request between its first hook and its completion. mapping is
// nil when the request has no secret.
type request struct {
	mapping *redact.Mapping
	stream  *redact.StreamRestorer
	seen    time.Time
}

type cancel struct {
	at          time.Time
	withSecrets bool
}

// New returns a gateway that blocks every request until Configure succeeds.
func New() *Gateway {
	g := &Gateway{
		setupError: errors.New("the plugin has no configuration yet"),
		ttl:        defaultRequestTTLSeconds * time.Second,
		requests:   map[string]*request{},
		now:        time.Now,
	}
	g.metrics = stats.New(func() time.Time { return g.now() })
	g.recent = recent.New(func() time.Time { return g.now() })
	g.notifier = notify.New(notify.Source{Host: hostname(), Version: Version}, func() time.Time { return g.now() })
	g.alerts = newAlerts(g.notifier, func() time.Time { return g.now() })
	g.startedAt = g.now()
	return g
}

func hostname() string {
	name, err := os.Hostname()
	if err != nil {
		return ""
	}
	return name
}

// Configure applies the plugin configuration. A broken configuration does not
// fail registration: CLIProxyAPI would then run without the plugin and send
// secrets upstream. Instead the gateway blocks requests and says why.
func (g *Gateway) Configure(raw []byte) error {
	// Settings with an error keep the last webhooks that work, so they can
	// tell that the plugin blocks every request.
	if webhooks, ok := usableWebhooks(raw); ok {
		g.notifier.Configure(webhooks)
	}
	if err := g.apply(raw); err != nil {
		return err
	}
	g.measureData()
	return nil
}

func (g *Gateway) apply(raw []byte) error {
	config, err := parseConfig(raw)
	var ready setup
	if err == nil {
		ready, err = build(config)
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.config.generation++
	g.config.appliedAt = g.now()
	g.config.key = keyInfo(config.KeyFile)
	// The alerts see the change while mu is held, so each request that the
	// new state blocks counts after the change, and not before it.
	defer g.alerts.configured(err)
	if err != nil {
		g.setupError = err
		g.config.effective = nil
		g.config.rules = nil
		// Settings that the plugin cannot read do not say that the list may stay.
		g.recent.SetEnabled(false)
		return err
	}
	g.recent.SetEnabled(ready.effective.ShowRecentSecrets)
	debug.SetMemoryLimit(int64(ready.effective.MemoryLimitMiB) << 20)
	// Mappings of requests in flight stay valid: they hold their own values.
	g.redactor, g.ttl, g.setupError = ready.redactor, ready.ttl, nil
	g.config.effective = &ready.effective
	g.config.rules = ready.rules
	return nil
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
			response = g.Block(req.SourceFormat, fmt.Errorf("%w: %v", redact.ErrInternal, recovered))
		}
	}()
	g.track(req.RequestID)
	redactor, setupError := g.current()
	if setupError != nil {
		return g.block(req.SourceFormat, fmt.Errorf("%w: secretguard is not configured: %v", redact.ErrInternal, setupError), true)
	}
	body := bytes.TrimSpace(req.Body)
	// Only JSON bodies carry prompts to a model API. Multipart uploads, such as
	// audio for transcription, pass unchanged.
	if len(body) == 0 || (body[0] != '{' && body[0] != '[') {
		return pluginapi.RequestInterceptResponse{}
	}
	result, err := redactor.RedactRequest(scope(req), req.Body)
	if err != nil {
		return g.Block(req.SourceFormat, err)
	}
	if err := g.remember(req.RequestID, result.Mapping); err != nil {
		return g.Block(req.SourceFormat, err)
	}
	g.metrics.Scanned(result.Rules, result.OpaqueExposures > 0)
	listed := g.recordRecent(result.Secrets)
	// A value that a person marked as not secret gets no event either: the
	// event would send them to a row that the list no longer has.
	alerted := slices.DeleteFunc(result.Secrets, func(secret redact.Secret) bool {
		return secret.Reason != "" && g.recent.Dismissed(secret.ID)
	})
	g.alerts.scanned(alerted, listed)
	g.metrics.Memory(g.memorySample())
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

// recordRecent adds the secrets of a request to the list of recent secrets,
// and tells whether the list took them.
func (g *Gateway) recordRecent(secrets []redact.Secret) bool {
	if len(secrets) == 0 || !g.recent.Enabled() {
		return false
	}
	findings := make([]recent.Finding, len(secrets))
	for index, secret := range secrets {
		findings[index] = recent.Finding{
			ID: secret.ID, Placeholder: secret.Placeholder, Rule: secret.Rule, Value: secret.Value, ExposedIn: secret.ExposedIn,
			NotReplaced: secret.Reason, Context: secret.Context,
		}
	}
	return g.recent.Record(findings)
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

// track notes a request, so the status can count open requests.
func (g *Gateway) track(requestID string) {
	if requestID == "" {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	g.sweep(now)
	entry := g.requests[requestID]
	if entry == nil {
		entry = &request{}
		g.requests[requestID] = entry
	}
	entry.seen = now
}

func (g *Gateway) remember(requestID string, mapping *redact.Mapping) error {
	if requestID == "" || mapping.Len() == 0 {
		return nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	entry := g.requests[requestID]
	if entry == nil {
		entry = &request{}
		g.requests[requestID] = entry
	}
	entry.seen = g.now()
	if entry.mapping == nil {
		entry.mapping, entry.stream = mapping, redact.NewStreamRestorer()
		return nil
	}
	merged, err := entry.mapping.Merge(mapping)
	if err != nil {
		return err
	}
	entry.mapping = merged
	return nil
}

// sweep drops requests that got no completion, at most once a minute. The
// caller holds mu.
func (g *Gateway) sweep(now time.Time) {
	if now.Sub(g.lastSweep) < time.Minute {
		return
	}
	g.lastSweep = now
	expired := 0
	for id, entry := range g.requests {
		if now.Sub(entry.seen) > g.ttl {
			delete(g.requests, id)
			expired++
		}
	}
	g.metrics.Expired(expired)
}

// lookup returns the request with a mapping, or nil.
func (g *Gateway) lookup(requestID string) *request {
	g.mu.Lock()
	defer g.mu.Unlock()
	entry := g.requests[requestID]
	if entry == nil || entry.mapping == nil {
		return nil
	}
	entry.seen = g.now()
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
	g.metrics.Restored(result.Restored, false)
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
	// CLIProxyAPI sends the chunks of one stream one after the other.
	before := entry.stream.Stats().Restored
	out, changed := entry.stream.Chunk(mapping, req.Body)
	g.metrics.Restored(entry.stream.Stats().Restored-before, true)
	if !changed || len(out) == 0 {
		return pluginapi.StreamChunkInterceptResponse{}
	}
	return pluginapi.StreamChunkInterceptResponse{Body: out}
}

// Complete forgets the request. Its secrets are not kept after this.
func (g *Gateway) Complete(completion pluginapi.RequestCompletion) {
	g.mu.Lock()
	defer g.mu.Unlock()
	entry := g.requests[completion.RequestID]
	delete(g.requests, completion.RequestID)
	if completion.Outcome != pluginapi.RequestCompletionCanceled {
		return
	}
	g.metrics.Canceled()
	now := g.now()
	recent := g.cancels[:0]
	for _, item := range g.cancels {
		if now.Sub(item.at) <= cancelWindow {
			recent = append(recent, item)
		}
	}
	g.cancels = append(recent, cancel{at: now, withSecrets: entry != nil && entry.mapping != nil})
}

// Reset forgets all requests and the list of recent secrets, for plugin
// shutdown.
func (g *Gateway) Reset() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.requests = map[string]*request{}
	g.recent.SetEnabled(false)
}

// Pending returns the number of open requests.
func (g *Gateway) Pending() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.requests)
}

// inFlight counts open requests, and those with secrets.
func (g *Gateway) inFlight() (open, withSecrets int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, entry := range g.requests {
		open++
		if entry.mapping != nil {
			withSecrets++
		}
	}
	return open, withSecrets
}

// Start begins the stop history and the memory samples. CLIProxyAPI also
// loads the plugin in a probe process that never registers it, so this runs
// on registration and not when the library loads.
func (g *Gateway) Start() {
	g.lifecycle.Lock()
	defer g.lifecycle.Unlock()
	if g.stopLoop != nil {
		return
	}
	g.startedAt = g.now()
	dir, err := dataDirectory()
	if err == nil {
		g.runs, err = runs.Open(filepath.Join(dir, "runs"), g.now)
	}
	if err != nil {
		g.runsError = err
	} else {
		if trends, ok := decodeSavedRun(g.runs.Previous()); ok {
			g.metrics.Import(trends)
		}
		for _, stop := range g.runs.Reaped() {
			g.alerts.stopped(stop)
		}
	}
	g.stopLoop, g.loopDone = make(chan struct{}), make(chan struct{})
	go g.loop(g.stopLoop, g.loopDone)
}

func (g *Gateway) loop(stop <-chan struct{}, done chan<- struct{}) {
	defer close(done)
	samples := time.NewTicker(sampleInterval)
	defer samples.Stop()
	lastCheckpoint := time.Time{}
	lastSave := time.Now().Truncate(time.Minute)
	for {
		select {
		case <-stop:
			return
		case at := <-samples.C:
			sample := g.memorySample()
			g.metrics.Memory(sample)
			g.alerts.memory(sample.Total(), debug.SetMemoryLimit(-1))
			g.alerts.flush(false)
			if at.Sub(lastCheckpoint) >= checkpointInterval {
				lastCheckpoint = at
				g.checkpoint()
			}
			// Once a minute, so a kill loses at most the minute it happens in.
			if minute := at.Truncate(time.Minute); minute.After(lastSave) {
				lastSave = minute
				g.saveTrends()
			}
		}
	}
}

// saveTrends saves the minute history for the next run.
func (g *Gateway) saveTrends() {
	g.lifecycle.Lock()
	store := g.runs
	g.lifecycle.Unlock()
	if store == nil {
		return
	}
	if err := g.saveTrendsTo(store); err != nil {
		g.lifecycle.Lock()
		g.runsError = err
		g.lifecycle.Unlock()
	}
}

func (g *Gateway) saveTrendsTo(store *runs.Store) error {
	raw, err := encodeSavedRun(g.metrics.Export())
	if err != nil {
		return err
	}
	return store.Save(raw)
}

func (g *Gateway) checkpoint() {
	g.lifecycle.Lock()
	store := g.runs
	g.lifecycle.Unlock()
	if store == nil {
		return
	}
	open, withSecrets := g.inFlight()
	if err := store.Checkpoint(open, withSecrets); err != nil {
		g.lifecycle.Lock()
		g.runsError = err
		g.lifecycle.Unlock()
	}
}

// Stop ends the memory samples and records a clean stop with the requests
// that it cuts: those still open, and those canceled just before. Then it
// sends the stop and the last batch of events to the webhooks, and waits for
// them for at most shutdownFlush.
func (g *Gateway) Stop() {
	stop, ok := g.stopRun()
	if !ok {
		return
	}
	g.alerts.stopped(stop)
	g.alerts.flush(true)
	g.notifier.Close(shutdownFlush)
}

func (g *Gateway) stopRun() (runs.Stop, bool) {
	g.lifecycle.Lock()
	defer g.lifecycle.Unlock()
	if g.stopLoop == nil {
		return runs.Stop{}, false
	}
	close(g.stopLoop)
	<-g.loopDone
	g.stopLoop = nil
	open, withSecrets := g.inFlight()
	g.mu.Lock()
	now := g.now()
	for _, item := range g.cancels {
		if now.Sub(item.at) <= cancelWindow {
			open++
			if item.withSecrets {
				withSecrets++
			}
		}
	}
	g.mu.Unlock()
	stop := runs.Stop{StartedAt: g.startedAt, StoppedAt: now, Clean: true, RequestsCut: open, RequestsCutWithSecrets: withSecrets}
	if g.runs == nil {
		return stop, true
	}
	if err := g.saveTrendsTo(g.runs); err != nil {
		fmt.Fprintf(os.Stderr, "secretguard: cannot save the trends: %v\n", err)
	}
	if err := g.runs.Close(open, withSecrets); err != nil {
		fmt.Fprintf(os.Stderr, "secretguard: cannot record the stop: %v\n", err)
	}
	g.runs = nil
	return stop, true
}

var memorySamples = []metrics.Sample{
	{Name: "/memory/classes/total:bytes"},
	{Name: "/memory/classes/heap/released:bytes"},
	{Name: "/memory/classes/heap/objects:bytes"},
	{Name: "/memory/classes/heap/free:bytes"},
	{Name: "/memory/classes/heap/unused:bytes"},
	{Name: "/gc/heap/live:bytes"},
}

var memoryMutex sync.Mutex

// runtimeMemory is what the Go runtime reports about the plugin's memory.
// Total is the memory that the Go memory limit counts: all memory of the
// runtime, less the heap that it gave back to the system. Live is the heap
// that the last garbage collection kept.
type runtimeMemory struct {
	total, objects, free, live uint64
}

func readRuntimeMemory() runtimeMemory {
	memoryMutex.Lock()
	defer memoryMutex.Unlock()
	metrics.Read(memorySamples)
	value := func(index int) uint64 { return memorySamples[index].Value.Uint64() }
	return runtimeMemory{
		total:   value(0) - value(1),
		objects: value(2),
		// Unused is the free space inside spans that hold objects: the runtime
		// keeps it for new objects, as it keeps free spans.
		free: value(3) + value(4),
		live: value(5),
	}
}

// splitMemory splits the memory by what it is for. The Go runtime cannot say
// which part of the plugin owns an object. cache estimates the scan cache, and
// data is the plugin's own data from measureData. Every other heap object is
// work on requests: request bodies and their copies during and after a scan,
// until the garbage collector frees them, and the mappings of open requests.
// The parts add up to total.
func splitMemory(memory runtimeMemory, cache, data uint64) stats.MemorySample {
	cache = min(cache, memory.objects)
	data = min(data, memory.objects-cache)
	free := min(memory.free, memory.total-min(memory.total, memory.objects))
	return stats.MemorySample{
		Requests: memory.objects - cache - data,
		Cache:    cache,
		Data:     data,
		Free:     free,
		Runtime:  memory.total - min(memory.total, memory.objects+free),
	}
}

// measureData measures the plugin's own data: the live heap after a garbage
// collection, less the scan cache and the mappings of open requests. It runs
// when the settings change, because the rules change only then, and a
// collection then costs a few milliseconds. The live heap of an ordinary
// collection would also hold the bodies of requests that a scan holds at that
// moment.
func (g *Gateway) measureData() {
	runtime.GC()
	live := readRuntimeMemory().live
	cache, open := g.knownMemory()
	g.mu.Lock()
	defer g.mu.Unlock()
	g.dataBytes = live - min(live, cache+open)
}

// knownMemory estimates the scan cache and the mappings of open requests.
func (g *Gateway) knownMemory() (cache, open uint64) {
	g.mu.Lock()
	redactor, setupError := g.redactor, g.setupError
	for _, entry := range g.requests {
		open += entry.mapping.Bytes()
	}
	g.mu.Unlock()
	if redactor != nil && setupError == nil {
		cache = redactor.CacheStats().Bytes
	}
	return cache, open
}

// memorySample splits the memory of the plugin now.
func (g *Gateway) memorySample() stats.MemorySample {
	cache, _ := g.knownMemory()
	g.mu.Lock()
	data := g.dataBytes
	g.mu.Unlock()
	return splitMemory(readRuntimeMemory(), cache, data)
}

// memoryInUse returns the memory that the Go memory limit counts.
func memoryInUse() uint64 {
	return readRuntimeMemory().total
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
// read, in the client's API format, and counts it.
func (g *Gateway) Block(format string, err error) pluginapi.RequestInterceptResponse {
	return g.block(format, err, false)
}

// block blocks a request. byBrokenSettings tells that the configuration is
// broken: the webhooks got protection_lost for these requests already.
func (g *Gateway) block(format string, err error, byBrokenSettings bool) pluginapi.RequestInterceptResponse {
	failure := redact.NewFailure(format, err)
	g.metrics.Blocked(failure.Code)
	g.alerts.blocked(failure.Code, byBrokenSettings)
	return pluginapi.RequestInterceptResponse{
		Terminate:       true,
		StatusCode:      failure.Status,
		ResponseHeaders: http.Header{"Content-Type": {"application/json"}},
		ResponseBody:    failure.Body,
	}
}
