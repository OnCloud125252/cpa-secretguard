package gateway

import (
	"context"
	"encoding/json"
	"runtime/debug"
	"slices"
	"time"

	"secretguard/detect"
	"secretguard/notify"
	"secretguard/recent"
	"secretguard/runs"

	stats "secretguard/metrics"
)

// Status is the answer of GET /v0/management/secretguard/status.
type Status struct {
	Version   string        `json:"version"`
	StartedAt time.Time     `json:"started_at"`
	Now       time.Time     `json:"now"`
	Config    ConfigStatus  `json:"config"`
	Counters  stats.Totals  `json:"counters"`
	Memory    MemoryStatus  `json:"memory"`
	History   stats.History `json:"history"`
	// HourlyHistory is the hour history, only for a range above the minute
	// history.
	HourlyHistory *stats.History `json:"hourly_history,omitempty"`
	Rules         []RuleStatus   `json:"rules"`
	Stops         StopsStatus    `json:"stops"`
	// RecentSecrets counts the list of recent secrets. The list itself has
	// its own route, so the page loads it only when a person asks.
	RecentSecrets recent.Summary `json:"recent_secrets"`
	// Webhooks is the state of each webhook, with only the scheme and host of
	// its URL.
	Webhooks []notify.Delivery `json:"webhooks"`
}

// ConfigStatus describes the last configuration that CLIProxyAPI sent.
// Generation grows with each configuration, so a client can wait until the
// plugin applies a change that it saved.
type ConfigStatus struct {
	OK         bool       `json:"ok"`
	Error      string     `json:"error"`
	Generation uint64     `json:"generation"`
	AppliedAt  time.Time  `json:"applied_at"`
	Key        KeyInfo    `json:"key"`
	Effective  *Effective `json:"effective"`
}

// MemoryStatus describes open requests and memory. MemoryBytes is the memory
// that the Go memory limit counts.
type MemoryStatus struct {
	InFlight            int         `json:"in_flight"`
	InFlightWithSecrets int         `json:"in_flight_with_secrets"`
	MemoryBytes         uint64      `json:"memory_bytes"`
	MemoryLimitBytes    int64       `json:"memory_limit_bytes"`
	Cache               CacheStatus `json:"cache"`
}

// CacheStatus describes the scan cache. Bytes estimates its memory.
type CacheStatus struct {
	Entries  int    `json:"entries"`
	Capacity int    `json:"capacity"`
	Hits     uint64 `json:"hits"`
	Misses   uint64 `json:"misses"`
	Bytes    uint64 `json:"bytes"`
}

// RuleStatus is one replace rule and the secrets it replaced since the
// plugin started. ID is the key <ruleset>/<rule ID>. Ruleset is the name of
// its ruleset, extra for an extra rule, or removed for a rule that replaced
// secrets and is no longer in the settings.
type RuleStatus struct {
	ID       string `json:"id"`
	Ruleset  string `json:"ruleset"`
	Disabled bool   `json:"disabled"`
	Hits     uint64 `json:"hits"`
}

// StopsStatus is the stop history, newest first. Error tells why the history
// is not available.
type StopsStatus struct {
	Error string      `json:"error"`
	Items []runs.Stop `json:"items"`
}

const sourceRemoved = "removed"

// Status returns the state of the plugin, with the last historySeconds of the
// minute history. It holds counts, rule IDs and settings, never a secret or a
// part of one.
func (g *Gateway) Status(historySeconds int) Status {
	snapshot := g.metrics.Snapshot(historySeconds)
	open, withSecrets := g.inFlight()

	g.mu.Lock()
	config := g.config
	setupError := g.setupError
	redactor := g.redactor
	g.mu.Unlock()

	status := Status{
		Version:   Version,
		StartedAt: g.startedAt,
		Now:       g.now(),
		Config: ConfigStatus{
			OK:         setupError == nil,
			Generation: config.generation,
			AppliedAt:  config.appliedAt,
			Key:        config.key,
			Effective:  config.effective,
		},
		Counters: snapshot.Totals,
		Memory: MemoryStatus{
			InFlight:            open,
			InFlightWithSecrets: withSecrets,
			MemoryBytes:         memoryInUse(),
			MemoryLimitBytes:    debug.SetMemoryLimit(-1),
		},
		History:       snapshot.History,
		HourlyHistory: snapshot.Hours,
		Rules:         ruleStatuses(config.rules, snapshot.RuleHits),
		Stops:         g.stops(),
		// The counts only: the list has its own route.
		RecentSecrets: g.recent.Summary(),
		Webhooks:      g.notifier.Status(),
	}
	if setupError != nil {
		status.Config.Error = setupError.Error()
	}
	if redactor != nil && setupError == nil {
		cache := redactor.CacheStats()
		status.Memory.Cache = CacheStatus{Entries: cache.Entries, Capacity: cache.Capacity, Hits: cache.Hits, Misses: cache.Misses, Bytes: cache.Bytes}
	}
	return status
}

func (g *Gateway) stops() StopsStatus {
	g.lifecycle.Lock()
	store, failure := g.runs, g.runsError
	g.lifecycle.Unlock()
	if failure != nil {
		return StopsStatus{Error: failure.Error(), Items: []runs.Stop{}}
	}
	if store == nil {
		return StopsStatus{Items: []runs.Stop{}}
	}
	items, err := store.Stops()
	if err != nil {
		return StopsStatus{Error: err.Error(), Items: []runs.Stop{}}
	}
	if items == nil {
		items = []runs.Stop{}
	}
	return StopsStatus{Items: items}
}

// ruleStatuses lists every replace rule of the settings, and rules that
// replaced secrets before the settings changed.
func ruleStatuses(rules []detect.RuleInfo, hits map[string]uint64) []RuleStatus {
	statuses := make([]RuleStatus, 0, len(rules))
	listed := map[string]bool{}
	for _, rule := range rules {
		listed[rule.Key] = true
		statuses = append(statuses, RuleStatus{ID: rule.Key, Ruleset: rule.Ruleset, Disabled: rule.Disabled, Hits: hits[rule.Key]})
	}
	var removed []string
	for key := range hits {
		if !listed[key] {
			removed = append(removed, key)
		}
	}
	slices.Sort(removed)
	for _, key := range removed {
		statuses = append(statuses, RuleStatus{ID: key, Ruleset: sourceRemoved, Hits: hits[key]})
	}
	return statuses
}

// RecentStatus is the answer of the recent secrets routes. Since is when the
// list started, null while it is off: it holds nothing older. Limits is the
// largest number of rows of each kind, and Dropped counts the rows that a
// full kind dropped since the list started. Items is empty while the list is
// off.
type RecentStatus struct {
	Enabled bool          `json:"enabled"`
	Since   *time.Time    `json:"since"`
	Limits  recent.Counts `json:"limits"`
	Dropped recent.Counts `json:"dropped"`
	Items   []recent.Item `json:"items"`
}

// ForgetRequest is the body of POST /v0/management/secretguard/recent/forget:
// the ID of one item, or all.
type ForgetRequest struct {
	ID  string `json:"id"`
	All bool   `json:"all"`
}

// Recent returns the list of recent secrets: the first and last characters of
// each value, never the whole value. With a window, each item tells whether a
// request held it then.
func (g *Gateway) Recent(window *recent.Window) RecentStatus {
	list := RecentStatus{
		Enabled: g.recent.Enabled(),
		Limits:  recent.Limits,
		Dropped: g.recent.Summary().Dropped,
		Items:   g.recent.Items(window),
	}
	if since := g.recent.Since(); !since.IsZero() {
		list.Since = &since
	}
	return list
}

// Forget removes one item or every item from the list, and returns the list.
func (g *Gateway) Forget(raw []byte) (RecentStatus, bool) {
	var request ForgetRequest
	if err := json.Unmarshal(raw, &request); err != nil || (request.ID == "") == !request.All {
		return RecentStatus{}, false
	}
	if request.All {
		g.recent.ForgetAll()
	} else {
		g.recent.Forget(request.ID)
	}
	return g.Recent(nil), true
}

// Dismiss marks a value that was not replaced as not secret: the list drops it
// and skips it from now on. It returns the list.
func (g *Gateway) Dismiss(raw []byte) (RecentStatus, bool) {
	var request ForgetRequest
	if err := json.Unmarshal(raw, &request); err != nil || request.ID == "" || !g.recent.Dismiss(request.ID) {
		return RecentStatus{}, false
	}
	return g.Recent(nil), true
}

// WebhookTestResult is the answer of POST
// /v0/management/secretguard/webhooks/test. Error tells why the webhook did
// not take the test message.
type WebhookTestResult struct {
	OK     bool         `json:"ok"`
	Errors []FieldError `json:"errors"`
	Error  string       `json:"error"`
}

// webhookTestTimeout bounds a test: one attempt, without a retry.
const webhookTestTimeout = 15 * time.Second

// TestWebhook sends a test message to a webhook that may not be saved yet.
func (g *Gateway) TestWebhook(raw []byte) WebhookTestResult {
	var webhook notify.Webhook
	if err := json.Unmarshal(raw, &webhook); err != nil {
		return WebhookTestResult{Errors: []FieldError{{Message: "The request is not valid JSON."}}}
	}
	// The test message goes to every webhook, whatever its events.
	webhook.Events = nil
	if problems := webhook.Check(); len(problems) > 0 {
		result := WebhookTestResult{}
		for _, problem := range problems {
			result.Errors = append(result.Errors, FieldError{Field: problem.Field, Message: problem.Message})
		}
		return result
	}
	ctx, cancel := context.WithTimeout(context.Background(), webhookTestTimeout)
	defer cancel()
	if message := g.notifier.Test(ctx, webhook); message != "" {
		return WebhookTestResult{Errors: []FieldError{}, Error: message}
	}
	return WebhookTestResult{OK: true, Errors: []FieldError{}}
}
