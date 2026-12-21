package gateway

import (
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	lru "github.com/hashicorp/golang-lru/v2"

	"secretguard/detect"
	"secretguard/notify"
	"secretguard/recent"
	"secretguard/redact"
	"secretguard/runs"
)

const (
	// batchInterval is how long the alerts collect events that come in
	// numbers, such as blocked requests, before they send one event for all.
	batchInterval = time.Minute
	// listedItems is the largest number of secrets or values that one event
	// lists. It counts the rest.
	listedItems = 10
	// rememberedIDs is the number of secrets and values whose event the
	// alerts remember, so a secret that every turn of a session sends again
	// gives one event and not one each minute.
	rememberedIDs = 10000
	// The memory alert starts at memoryHighShare of the memory limit, and
	// ends below memoryNormalShare, so a value near one line does not send an
	// event at each sample.
	memoryHighShare   = 0.9
	memoryNormalShare = 0.75
	// shutdownFlush is how long a shutdown waits for the webhooks.
	shutdownFlush = 5 * time.Second
)

// alerts finds the changes of state that the webhooks get. It sends a change,
// such as the start and the end of a broken configuration, once. It collects
// events that come in numbers for batchInterval and sends one event for them.
// It is safe for concurrent use.
type alerts struct {
	notifier *notify.Notifier
	now      func() time.Time

	mu sync.Mutex
	// broken is true while the configuration is broken. brokenBlocked counts
	// the requests blocked since brokenSince: protection_lost tells about
	// them, so requests_blocked does not.
	broken        bool
	brokenSince   time.Time
	brokenBlocked uint64
	memoryHigh    bool

	// batchStart is the time of the first event of the batch, or zero when
	// the batch is empty.
	batchStart   time.Time
	blockedCodes map[string]uint64
	exposed      []exposedSecret
	exposedCount int
	// exposedUnlisted tells that the list of recent secrets misses a secret
	// of the batch, also one past the listed items.
	exposedUnlisted bool
	missed          []missedValue
	missedCount     int
	// notified holds the IDs of secrets and values that were in an event.
	notifiedExposed *lru.Cache[string, struct{}]
	notifiedMissed  *lru.Cache[string, struct{}]
}

// exposedSecret is a secret that went upstream unchanged, as an event lists
// it: its placeholder, never its value. Listed tells that the list of recent
// secrets was on, so it has the secret. Masked goes only to the webhooks that
// show masked values.
type exposedSecret struct {
	Rule        string     `json:"rule"`
	Placeholder string     `json:"placeholder"`
	Fields      []string   `json:"fields"`
	Listed      bool       `json:"in_recent_secrets"`
	Masked      *valueEnds `json:"masked,omitempty"`
}

// missedValue is a value that no rule replaced, as an event lists it: its
// short ID, never the value. The search of the list of recent secrets finds
// the value by the ID. A value that no rule replaced comes only from the
// watch, which runs only while the list is on, so the list has it. KeyName
// is the key before the value, such as DB_PASSWORD. Masked goes only to the
// webhooks that show masked values.
type missedValue struct {
	ID      string     `json:"id"`
	Rule    string     `json:"rule"`
	Reason  string     `json:"reason"`
	KeyName string     `json:"key_name"`
	Masked  *valueEnds `json:"masked,omitempty"`
}

// valueEnds are the characters at each end of a value, as the list of recent
// secrets shows them, and its length in characters. Head and Tail are empty
// for a value that is too short and for a PEM block.
type valueEnds struct {
	Head   string `json:"head"`
	Tail   string `json:"tail"`
	Length int    `json:"length"`
}

func endsOf(value string) *valueEnds {
	head, tail, length := recent.Mask(value)
	return &valueEnds{Head: head, Tail: tail, Length: length}
}

func (ends valueEnds) String() string {
	length := plural(ends.Length, "character")
	if ends.Head == "" {
		return "not shown, " + length
	}
	return ends.Head + "…" + ends.Tail + ", " + length
}

// withMasks returns the event that build makes without masked values, with
// the event that has them as its WithMasks.
func withMasks(build func(masked bool) notify.Event) notify.Event {
	event := build(false)
	masked := build(true)
	event.WithMasks = &masked
	return event
}

func newAlerts(notifier *notify.Notifier, now func() time.Time) *alerts {
	exposed, _ := lru.New[string, struct{}](rememberedIDs)
	missed, _ := lru.New[string, struct{}](rememberedIDs)
	return &alerts{notifier: notifier, now: now, blockedCodes: map[string]uint64{}, notifiedExposed: exposed, notifiedMissed: missed}
}

// configured takes the result of each configuration.
func (a *alerts) configured(err error) {
	a.mu.Lock()
	now := a.now()
	var event *notify.Event
	switch {
	case err != nil && !a.broken:
		a.broken, a.brokenSince, a.brokenBlocked = true, now, 0
		event = protectionLostEvent(now, err)
	case err == nil && a.broken:
		a.broken = false
		event = protectionRestoredEvent(now, a.brokenSince, a.brokenBlocked)
	}
	a.mu.Unlock()
	if event != nil {
		a.notifier.Send(*event)
	}
}

// blocked counts a blocked request. A request that broken settings blocked
// counts for protection_restored.
func (a *alerts) blocked(code string, byBrokenSettings bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if byBrokenSettings {
		a.brokenBlocked++
		return
	}
	a.blockedCodes[code]++
	a.startBatch()
}

// scanned takes the secrets of a request. It collects secrets that went
// upstream unchanged and values that no rule replaced, once each. listed
// tells that the list of recent secrets recorded these secrets.
func (a *alerts) scanned(secrets []redact.Secret, listed bool) {
	if !slices.ContainsFunc(secrets, func(secret redact.Secret) bool { return len(secret.ExposedIn) > 0 || secret.Reason != "" }) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, secret := range secrets {
		switch {
		case len(secret.ExposedIn) > 0:
			if seen, _ := a.notifiedExposed.ContainsOrAdd(secret.ID, struct{}{}); seen {
				continue
			}
			a.exposedCount++
			a.exposedUnlisted = a.exposedUnlisted || !listed
			if len(a.exposed) < listedItems {
				a.exposed = append(a.exposed, exposedSecret{Rule: secret.Rule, Placeholder: secret.Placeholder, Fields: slices.Clone(secret.ExposedIn), Listed: listed, Masked: endsOf(secret.Value)})
			}
		case secret.Reason != "":
			if seen, _ := a.notifiedMissed.ContainsOrAdd(secret.ID, struct{}{}); seen {
				continue
			}
			a.missedCount++
			if len(a.missed) < listedItems {
				a.missed = append(a.missed, missedValue{ID: redact.ShortID(secret.ID), Rule: secret.Rule, Reason: secret.Reason, KeyName: secret.Context, Masked: endsOf(secret.Value)})
			}
		default:
			continue
		}
		a.startBatch()
	}
}

// startBatch notes the first event of a batch. The caller holds mu.
func (a *alerts) startBatch() {
	if a.batchStart.IsZero() {
		a.batchStart = a.now()
	}
}

// memory takes a sample of the memory and its limit.
func (a *alerts) memory(used uint64, limit int64) {
	if limit <= 0 || limit == 1<<63-1 {
		return
	}
	share := float64(used) / float64(limit)
	a.mu.Lock()
	var event *notify.Event
	switch {
	case !a.memoryHigh && share >= memoryHighShare:
		a.memoryHigh = true
		event = memoryEvent(a.now(), true, used, limit)
	case a.memoryHigh && share < memoryNormalShare:
		a.memoryHigh = false
		event = memoryEvent(a.now(), false, used, limit)
	}
	a.mu.Unlock()
	if event != nil {
		a.notifier.Send(*event)
	}
}

// stopped sends a stop of the plugin.
func (a *alerts) stopped(stop runs.Stop) {
	a.notifier.Send(stoppedEvent(a.now(), stop))
}

// flush sends the batch when it is batchInterval old, or at once with force.
func (a *alerts) flush(force bool) {
	a.mu.Lock()
	now := a.now()
	if a.batchStart.IsZero() || (!force && now.Sub(a.batchStart) < batchInterval) {
		a.mu.Unlock()
		return
	}
	window := batchWindow{From: a.batchStart.UTC(), To: now.UTC()}
	var events []notify.Event
	if a.exposedCount > 0 {
		events = append(events, exposedEvent(now, window, a.exposed, a.exposedCount, !a.exposedUnlisted))
	}
	if a.missedCount > 0 {
		events = append(events, missedEvent(now, window, a.missed, a.missedCount))
	}
	if len(a.blockedCodes) > 0 {
		events = append(events, blockedEvent(now, window, a.blockedCodes))
	}
	a.batchStart = time.Time{}
	a.blockedCodes = map[string]uint64{}
	a.exposed, a.exposedCount, a.exposedUnlisted = nil, 0, false
	a.missed, a.missedCount = nil, 0
	a.mu.Unlock()
	for _, event := range events {
		a.notifier.Send(event)
	}
}

// batchWindow is the time of the events of a batch.
type batchWindow struct {
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
}

func plural(count int, word string) string {
	if count == 1 {
		return "1 " + word
	}
	return fmt.Sprintf("%d %ss", count, word)
}

// duration names a time span in its largest unit and the unit after it,
// such as 1 d 2 h or 4 min 12 s.
func duration(span time.Duration) string {
	seconds := int64(max(span, 0) / time.Second)
	units := []struct {
		size int64
		name string
	}{{86400, "d"}, {3600, "h"}, {60, "min"}, {1, "s"}}
	for index, unit := range units {
		count := seconds / unit.size
		if count == 0 && unit.size > 1 {
			continue
		}
		text := fmt.Sprintf("%d %s", count, unit.name)
		if index+1 < len(units) {
			next := units[index+1]
			if rest := seconds % unit.size / next.size; rest > 0 {
				text += fmt.Sprintf(" %d %s", rest, next.name)
			}
		}
		return text
	}
	return ""
}

func protectionLostEvent(now time.Time, err error) *notify.Event {
	return &notify.Event{
		Type:     notify.ProtectionLost,
		Severity: notify.Critical,
		Time:     now,
		Title:    "Blocking every request: settings error",
		Text:     "No request goes to the model API until the settings work.",
		Action:   "Fix the error on the Settings tab of the SecretGuard dashboard, or in config.yaml.",
		Fields:   []notify.Field{{Name: "Error", Value: err.Error(), Code: true}},
		Details:  map[string]any{"error": err.Error()},
	}
}

func protectionRestoredEvent(now, since time.Time, blocked uint64) *notify.Event {
	span := now.Sub(since)
	return &notify.Event{
		Type:     notify.ProtectionRestored,
		Severity: notify.Info,
		Time:     now,
		Title:    "Protecting requests again",
		Text:     "The settings work. Requests go to the model API with placeholders again.",
		Fields: []notify.Field{
			{Name: "Blocked requests", Value: fmt.Sprintf("%d", blocked), Short: true},
			{Name: "Blocked for", Value: duration(span), Short: true},
		},
		Details: map[string]any{"blocked_requests": blocked, "broken_since": since.UTC(), "broken_seconds": int64(span / time.Second)},
	}
}

// exposedEvent lists the first secrets of a batch. allListed tells that the
// list of recent secrets has every secret of the batch, also those past the
// listed items.
func exposedEvent(now time.Time, window batchWindow, secrets []exposedSecret, count int, allListed bool) notify.Event {
	// The list of recent secrets finds the secret of a placeholder, but only
	// when it was on as the request came.
	action := "Rotate each secret, then start a new session. Search a placeholder in Recent secrets to find its secret."
	if !allListed {
		action = "Rotate each secret of these rules, then start a new session. To see the secret of a placeholder next time, turn on show_recent_secrets."
	}
	return withMasks(func(masked bool) notify.Event {
		listed := slices.Clone(secrets)
		fields := make([]notify.Field, 0, len(listed)+1)
		for index, secret := range listed {
			value := secret.Rule + " in " + strings.Join(secret.Fields, ", ")
			if masked && secret.Masked != nil {
				value = secret.Masked.String() + " · " + value
			} else {
				listed[index].Masked = nil
			}
			fields = append(fields, notify.Field{Name: secret.Placeholder, Value: value, Code: true})
		}
		if count > len(listed) {
			fields = append(fields, notify.Field{Name: "More", Value: plural(count-len(listed), "secret")})
		}
		return notify.Event{
			Type:     notify.SecretsSentUnchanged,
			Severity: notify.Critical,
			Time:     now,
			Title:    plural(count, "secret") + " sent to the model API unchanged",
			Text:     "A signed field, such as thinking text, held them. The plugin cannot change a signed field.",
			Action:   action,
			Fields:   fields,
			Details:  map[string]any{"from": window.From, "to": window.To, "count": count, "secrets": listed},
		}
	})
}

var reasonTexts = map[string]string{
	detect.MissRuleOff:  "its rule is off",
	detect.MissTooShort: "shorter than min_length",
	detect.MissWatch:    "watch rule only",
}

// missedEvent lists the first values of a batch.
func missedEvent(now time.Time, window batchWindow, values []missedValue, count int) notify.Event {
	return withMasks(func(masked bool) notify.Event {
		listed := slices.Clone(values)
		fields := make([]notify.Field, 0, len(listed)+1)
		for index, value := range listed {
			name := "ID " + value.ID
			if value.KeyName != "" {
				name = value.KeyName + " · " + name
			}
			reason := reasonTexts[value.Reason]
			if reason == "" {
				reason = value.Reason
			}
			text := value.Rule + ": " + reason
			if masked && value.Masked != nil {
				text = value.Masked.String() + " · " + text
			} else {
				listed[index].Masked = nil
			}
			fields = append(fields, notify.Field{Name: name, Value: text, Code: true})
		}
		if count > len(listed) {
			fields = append(fields, notify.Field{Name: "More", Value: plural(count-len(listed), "value")})
		}
		return notify.Event{
			Type:     notify.ValuesNotReplaced,
			Severity: notify.Warning,
			Time:     now,
			Title:    plural(count, "possible secret") + " sent without a placeholder",
			Text:     "A rule found them, but no rule replaced them.",
			Action:   "Search each ID in Recent secrets to see its value. Rotate each real secret, and add or turn on a replace rule for it.",
			Fields:   fields,
			Details:  map[string]any{"from": window.From, "to": window.To, "count": count, "values": listed},
		}
	})
}

const codeInternal = "secretguard_internal"

var blockedTexts = map[string]string{
	"secretguard_malformed_json": "Bad JSON",
	"secretguard_body_too_large": "Body above max_body_bytes",
	codeInternal:                 "Internal error",
}

func blockedEvent(now time.Time, window batchWindow, byCode map[string]uint64) notify.Event {
	var total uint64
	codes := slices.Sorted(maps.Keys(byCode))
	fields := make([]notify.Field, 0, len(codes))
	for _, code := range codes {
		total += byCode[code]
		name := blockedTexts[code]
		if name == "" {
			name = code
		}
		fields = append(fields, notify.Field{Name: name, Value: fmt.Sprintf("%d", byCode[code]), Short: true})
	}
	event := notify.Event{
		Type:     notify.RequestsBlocked,
		Severity: notify.Warning,
		Time:     now,
		Title:    plural(int(total), "request") + " blocked",
		Text:     "The plugin could not check them, so it did not send them. Each client got an error.",
		Fields:   fields,
		Details:  map[string]any{"from": window.From, "to": window.To, "count": total, "by_code": byCode},
	}
	// Bad JSON and a large body are errors of the client. Only an internal
	// error needs a person.
	if byCode[codeInternal] > 0 {
		event.Action = "Report the internal errors as a bug, with the SecretGuard lines from the CLIProxyAPI log."
	}
	return event
}

func stoppedEvent(now time.Time, stop runs.Stop) notify.Event {
	event := notify.Event{
		Type:     notify.PluginStopped,
		Severity: notify.Warning,
		Time:     now,
		Details:  stop,
	}
	if stop.Clean {
		event.Title = "Stopped"
		event.Text = "CLIProxyAPI stopped the plugin, for a restart or an update. Requests skip the plugin until it starts again."
		event.Action = "If CLIProxyAPI did not start again, start it, or stop its clients."
	} else {
		event.Title = "Ended without a shutdown"
		event.Text = "The last run ended without a shutdown, for example after a kill or a crash. The plugin runs again now."
		event.Fields = append(event.Fields, notify.Field{Name: "Last seen", Time: stop.StoppedAt})
	}
	event.Fields = append(event.Fields, notify.Field{Name: "Ran for", Value: duration(stop.StoppedAt.Sub(stop.StartedAt)), Short: true})
	if stop.RequestsCut > 0 {
		event.Fields = append(event.Fields, notify.Field{
			Name:  "Requests cut",
			Value: fmt.Sprintf("%d, %d with secrets", stop.RequestsCut, stop.RequestsCutWithSecrets),
			Short: true,
		})
	}
	return event
}

func memoryEvent(now time.Time, high bool, used uint64, limit int64) *notify.Event {
	percent := int(float64(used) * 100 / float64(limit))
	event := &notify.Event{
		Type:     notify.MemoryNormal,
		Severity: notify.Info,
		Time:     now,
		Title:    fmt.Sprintf("Memory at %d%% of the limit again", percent),
		Text:     "Garbage collection and requests run at their normal speed again.",
		Fields:   []notify.Field{{Name: "Memory", Value: fmt.Sprintf("%d MiB of %d MiB", used>>20, limit>>20), Short: true}},
		Details:  map[string]any{"memory_bytes": used, "limit_bytes": limit},
	}
	if high {
		event.Type, event.Severity = notify.MemoryHigh, notify.Warning
		event.Title = fmt.Sprintf("Memory at %d%% of the limit", percent)
		event.Text = "Above the limit, the plugin collects garbage more often, and requests get slower."
		event.Action = "Raise memory_limit_mib, or lower scan_cache_entries."
	}
	return event
}
