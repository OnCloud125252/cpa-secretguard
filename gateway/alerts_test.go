package gateway

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginabi"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"

	"secretguard/internal/fake"
	stats "secretguard/metrics"
	"secretguard/notify"
	"secretguard/redact"
	"secretguard/runs"
)

// receivedEvent is an event as the generic JSON format sends it.
type receivedEvent struct {
	Type     string          `json:"type"`
	Severity string          `json:"severity"`
	Title    string          `json:"title"`
	Details  json.RawMessage `json:"details"`
	raw      string
}

// webhookServer records the events that it gets.
type webhookServer struct {
	*httptest.Server
	mu     sync.Mutex
	events []receivedEvent
}

func newWebhookServer(t *testing.T) *webhookServer {
	server := &webhookServer{}
	server.Server = httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		raw, _ := io.ReadAll(request.Body)
		var event receivedEvent
		if err := json.Unmarshal(raw, &event); err != nil {
			t.Errorf("the webhook got a body that is not JSON: %s", raw)
		}
		event.raw = string(raw)
		server.mu.Lock()
		server.events = append(server.events, event)
		server.mu.Unlock()
		writer.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(server.Close)
	return server
}

func (s *webhookServer) received() []receivedEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]receivedEvent(nil), s.events...)
}

func (s *webhookServer) types() []string {
	var types []string
	for _, event := range s.received() {
		types = append(types, event.Type)
	}
	return types
}

// waitFor waits until the webhook got an event of a type, and returns it.
func (s *webhookServer) waitFor(t *testing.T, eventType string) receivedEvent {
	t.Helper()
	for range 400 {
		for _, event := range s.received() {
			if event.Type == eventType {
				return event
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("no %s event, got %v", eventType, s.types())
	return receivedEvent{}
}

func webhookLines(urls ...string) string {
	text := "webhooks:\n"
	for _, target := range urls {
		text += "  - url: " + target + "\n"
	}
	return text
}

func TestWebhooksTellWhenProtectionIsLostAndBack(t *testing.T) {
	server := newWebhookServer(t)
	plugin := NewPlugin()
	register(t, plugin, "key_file: /nonexistent/key\n"+webhookLines(server.URL+"/hook"))
	lost := server.waitFor(t, notify.ProtectionLost)
	if lost.Severity != "critical" || !strings.Contains(string(lost.Details), "nonexistent") {
		t.Fatalf("protection_lost = %+v", lost)
	}
	for _, id := range []string{"a", "b", "c"} {
		intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: id, Body: []byte(`{"input":"x"}`)})
	}
	reconfigure(t, plugin, "key_file: "+writeKey(t, strings.Repeat("0f", 32))+"\n"+webhookLines(server.URL+"/hook"))
	restored := server.waitFor(t, notify.ProtectionRestored)
	var details struct {
		BlockedRequests uint64 `json:"blocked_requests"`
	}
	if err := json.Unmarshal(restored.Details, &details); err != nil || details.BlockedRequests != 3 {
		t.Fatalf("protection_restored = %s", restored.raw)
	}
	// The blocked requests were in protection_lost, so no batch tells them
	// again. The same good settings again change nothing.
	reconfigure(t, plugin, "key_file: "+writeKey(t, strings.Repeat("0f", 32))+"\n"+webhookLines(server.URL+"/hook"))
	plugin.gateway.alerts.flush(true)
	plugin.gateway.notifier.Close(time.Second)
	if types := server.types(); strings.Join(types, ",") != "protection_lost,protection_restored" {
		t.Fatalf("events = %v", types)
	}
}

func TestBrokenWebhooksKeepTheLastWorkingOnes(t *testing.T) {
	server := newWebhookServer(t)
	plugin := NewPlugin()
	keyLine := "key_file: " + writeKey(t, strings.Repeat("0f", 32)) + "\n"
	register(t, plugin, keyLine+webhookLines(server.URL))
	reconfigure(t, plugin, keyLine+"webhooks:\n  - url: "+server.URL+"\n    format: teams\n")
	lost := server.waitFor(t, notify.ProtectionLost)
	if !strings.Contains(string(lost.Details), "webhooks.0.format") {
		t.Fatalf("protection_lost = %s", lost.raw)
	}
	if !strings.Contains(status(t, plugin).Config.Error, "webhooks.0.format") {
		t.Fatal("a broken webhook must be an error of the settings")
	}
	// YAML that cannot be read keeps the webhooks too.
	reconfigure(t, plugin, keyLine+webhookLines(server.URL))
	server.waitFor(t, notify.ProtectionRestored)
	reconfigure(t, plugin, "key_file: [")
	if len(status(t, plugin).Webhooks) != 1 {
		t.Fatal("YAML that cannot be read must keep the webhooks")
	}
}

func TestWebhooksGetBatches(t *testing.T) {
	server := newWebhookServer(t)
	plugin := NewPlugin()
	gateway := plugin.gateway
	// The memory loop reads the clock too.
	var clock sync.Mutex
	current := time.Now()
	gateway.now = func() time.Time {
		clock.Lock()
		defer clock.Unlock()
		return current
	}
	advance := func(by time.Duration) {
		clock.Lock()
		defer clock.Unlock()
		current = current.Add(by)
	}
	masking := newWebhookServer(t)
	register(t, plugin, "key_file: "+writeKey(t, strings.Repeat("0f", 32))+"\nshow_recent_secrets: true\n"+webhookLines(server.URL)+
		"  - url: "+masking.URL+"\n    show_masked_values: true\n")

	exposed, password := fake.GitHubToken(70), "CorrectHorseStaple"
	body := `{"messages":[{"role":"user","content":` + quote("token "+exposed+" DB_PASSWORD="+password) + `},` +
		`{"role":"assistant","content":[{"type":"thinking","thinking":` + quote("the token "+exposed) + `,"signature":"sig"}]}]}`
	for _, id := range []string{"first", "second"} {
		intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: id, SourceFormat: "claude", Body: []byte(body)})
	}
	intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: "bad", Body: []byte(`{"input":`)})

	gateway.alerts.flush(false)
	advance(batchInterval - time.Second)
	gateway.alerts.flush(false)
	if len(server.received()) != 0 {
		t.Fatalf("a batch went out before its interval: %v", server.types())
	}
	advance(time.Second)
	gateway.alerts.flush(false)

	unchanged := server.waitFor(t, notify.SecretsSentUnchanged)
	var secrets struct {
		Count   int             `json:"count"`
		Secrets []exposedSecret `json:"secrets"`
	}
	_ = json.Unmarshal(unchanged.Details, &secrets)
	if secrets.Count != 1 || len(secrets.Secrets) != 1 || secrets.Secrets[0].Rule != "gitleaks/github-pat" ||
		!strings.HasPrefix(secrets.Secrets[0].Placeholder, "[[SECRET_") || strings.Join(secrets.Secrets[0].Fields, ",") != "thinking" || secrets.Secrets[0].Masked != nil {
		t.Fatalf("secrets_sent_unchanged = %s", unchanged.raw)
	}
	missed := server.waitFor(t, notify.ValuesNotReplaced)
	var values struct {
		Count  int           `json:"count"`
		Values []missedValue `json:"values"`
	}
	_ = json.Unmarshal(missed.Details, &values)
	if values.Count != 1 || values.Values[0].KeyName != "DB_PASSWORD" || values.Values[0].Reason != "watch" || values.Values[0].Masked != nil {
		t.Fatalf("values_not_replaced = %s", missed.raw)
	}
	// The ID finds the value in the list of recent secrets, as the search of
	// the status page does.
	missedID := values.Values[0].ID
	if len(missedID) != 8 {
		t.Fatalf("values_not_replaced must name the value by its ID: %s", missed.raw)
	}
	list, _ := recentList(t, plugin)
	var found []string
	for _, item := range list.Items {
		if strings.HasPrefix(item.ID, "[[SECRET_"+missedID) {
			found = append(found, item.Context)
		}
	}
	if strings.Join(found, ",") != "DB_PASSWORD" {
		t.Fatalf("the ID %s finds %v in the list of recent secrets", missedID, found)
	}
	blocked := server.waitFor(t, notify.RequestsBlocked)
	if !strings.Contains(string(blocked.Details), `"secretguard_malformed_json":1`) {
		t.Fatalf("requests_blocked = %s", blocked.raw)
	}
	for _, event := range server.received() {
		if strings.Contains(event.raw, exposed) || strings.Contains(event.raw, password) || strings.Contains(event.raw, `"masked"`) {
			t.Fatalf("an event holds a secret or a part of one: %s", event.raw)
		}
	}

	// The webhook that shows masked values gets the ends of each value, as
	// the list of recent secrets shows them, and never a whole value.
	_ = json.Unmarshal(masking.waitFor(t, notify.SecretsSentUnchanged).Details, &secrets)
	if ends := secrets.Secrets[0].Masked; ends == nil || ends.Head != exposed[:4] || ends.Tail != exposed[len(exposed)-4:] || ends.Length != len(exposed) {
		t.Fatalf("masked secret = %+v", ends)
	}
	_ = json.Unmarshal(masking.waitFor(t, notify.ValuesNotReplaced).Details, &values)
	if ends := values.Values[0].Masked; ends == nil || *ends != (valueEnds{Head: "Co", Tail: "le", Length: len(password)}) {
		t.Fatalf("masked value = %+v", ends)
	}
	for _, event := range masking.received() {
		if strings.Contains(event.raw, exposed) || strings.Contains(event.raw, password) {
			t.Fatalf("an event holds a secret: %s", event.Type)
		}
	}

	// The same secrets later give no new event.
	intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: "third", SourceFormat: "claude", Body: []byte(body)})
	gateway.alerts.flush(true)
	gateway.notifier.Close(time.Second)
	if count := len(server.received()); count != 3 {
		t.Fatalf("got %d events, want 3: %v", count, server.types())
	}
}

func TestShutdownSendsTheStop(t *testing.T) {
	server := newWebhookServer(t)
	plugin := NewPlugin()
	register(t, plugin, "key_file: "+writeKey(t, strings.Repeat("0f", 32))+"\n"+webhookLines(server.URL))
	intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: "bad", Body: []byte(`{`)})
	plugin.Shutdown()
	// Shutdown waits for the webhooks, and sends the last batch first.
	if types := strings.Join(server.types(), ","); types != "plugin_stopped,requests_blocked" {
		t.Fatalf("events = %s", types)
	}
	stopped := server.received()[0]
	if !strings.Contains(string(stopped.Details), `"clean":true`) || stopped.Title != "Stopped" {
		t.Fatalf("plugin_stopped = %s", stopped.raw)
	}
}

func TestMemoryAlertHasHysteresis(t *testing.T) {
	server := newWebhookServer(t)
	notifier := notify.New(notify.Source{}, time.Now)
	notifier.Configure([]notify.Webhook{{URL: server.URL}})
	watcher := newAlerts(notifier, time.Now)
	const limit = 1000
	for _, used := range []uint64{500, 899, 900, 950, 800, 750, 749, 600, 950} {
		watcher.memory(used, limit)
	}
	watcher.memory(10, 1<<63-1)
	notifier.Close(time.Second)
	if types := strings.Join(server.types(), ","); types != "memory_high,memory_normal,memory_high" {
		t.Fatalf("events = %s", types)
	}
}

func TestWebhookTestRoute(t *testing.T) {
	server := newWebhookServer(t)
	plugin := configured(t)
	result := decodeJSON[WebhookTestResult](t, manage(t, plugin, http.MethodPost, webhookTestPath, map[string]any{"url": server.URL, "format": "json", "events": []string{"memory_high"}}, nil))
	if !result.OK || result.Error != "" || len(server.types()) != 1 || server.types()[0] != notify.Test {
		t.Fatalf("test = %+v, events %v", result, server.types())
	}
	result = decodeJSON[WebhookTestResult](t, manage(t, plugin, http.MethodPost, webhookTestPath, map[string]any{"url": "ftp://x", "format": "teams"}, nil))
	if result.OK || len(result.Errors) != 2 {
		t.Fatalf("a bad webhook = %+v", result)
	}
	refusing := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.WriteHeader(http.StatusNotFound)
	}))
	defer refusing.Close()
	result = decodeJSON[WebhookTestResult](t, manage(t, plugin, http.MethodPost, webhookTestPath, map[string]any{"url": refusing.URL + "/token"}, nil))
	if result.OK || result.Error != "the webhook answered 404 Not Found" {
		t.Fatalf("a refused test = %+v", result)
	}
}

func TestStatusMasksWebhooks(t *testing.T) {
	plugin := NewPlugin()
	register(t, plugin, "key_file: "+writeKey(t, strings.Repeat("0f", 32))+"\nwebhooks:\n  - url: https://discord.com/api/webhooks/1/secret-token\n    format: discord\n    events: [protection_lost]\n")
	response := manage(t, plugin, http.MethodGet, statusPath, nil, nil)
	if strings.Contains(string(response.Body), "secret-token") {
		t.Fatal("the status must not show the path of a webhook URL")
	}
	webhooks := decodeJSON[Status](t, response).Webhooks
	if len(webhooks) != 1 || webhooks[0].URL != "https://discord.com/…" || webhooks[0].Format != "discord" || strings.Join(webhooks[0].Events, ",") != "protection_lost" {
		t.Fatalf("webhooks = %+v", webhooks)
	}
	if configured := status(t, configured(t)).Webhooks; configured == nil || len(configured) != 0 {
		t.Fatalf("without webhooks the status lists none: %+v", configured)
	}
}

func TestDuration(t *testing.T) {
	for span, want := range map[time.Duration]string{
		0:                              "0 s",
		12 * time.Second:               "12 s",
		4*time.Minute + 12*time.Second: "4 min 12 s",
		26 * time.Hour:                 "1 d 2 h",
		26*time.Hour + 3*time.Minute:   "1 d 2 h",
		2 * time.Hour:                  "2 h",
		2*time.Hour + 30*time.Second:   "2 h",
		-time.Second:                   "0 s",
	} {
		if got := duration(span); got != want {
			t.Errorf("duration(%v) = %q, want %q", span, got, want)
		}
	}
}

func TestEventsSayWhatToDo(t *testing.T) {
	now := time.Now()
	window := batchWindow{From: now, To: now}
	clientErrors := blockedEvent(now, window, map[string]uint64{"secretguard_malformed_json": 2})
	internal := blockedEvent(now, window, map[string]uint64{"secretguard_internal": 1})
	if clientErrors.Action != "" || internal.Action == "" {
		t.Fatalf("only an internal error needs a person: %q, %q", clientErrors.Action, internal.Action)
	}
	if high, normal := memoryEvent(now, true, 241<<20, 256<<20), memoryEvent(now, false, 150<<20, 256<<20); high.Title != "Memory at 94% of the limit" || high.Action == "" || normal.Action != "" {
		t.Fatalf("memory events: %+v, %+v", high, normal)
	}
	clean := stoppedEvent(now, runs.Stop{StartedAt: now.Add(-time.Hour), StoppedAt: now, Clean: true})
	for _, field := range clean.Fields {
		if field.Name == "Requests cut" {
			t.Fatal("a stop that cut no request does not list the cut requests")
		}
	}
	unclean := stoppedEvent(now, runs.Stop{StartedAt: now.Add(-time.Hour), StoppedAt: now, RequestsCut: 2})
	if unclean.Fields[0].Name != "Last seen" || !unclean.Fields[0].Time.Equal(now) || len(unclean.Fields) != 3 {
		t.Fatalf("unclean stop fields = %+v", unclean.Fields)
	}
}

func TestRestoredCountsEveryRequestOfTheBrokenTime(t *testing.T) {
	server := newWebhookServer(t)
	plugin := NewPlugin()
	goodSettings := "key_file: " + writeKey(t, strings.Repeat("0f", 32)) + "\n" + webhookLines(server.URL)
	register(t, plugin, goodSettings)
	// Requests run while the settings break, so some of them see the change
	// as it happens.
	stop := make(chan struct{})
	var workers sync.WaitGroup
	// A failed wait ends the test at once: the cleanup stops the workers
	// then too.
	var stopOnce sync.Once
	stopWorkers := func() {
		stopOnce.Do(func() { close(stop) })
		workers.Wait()
	}
	t.Cleanup(stopWorkers)
	for worker := range 8 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for index := 0; ; index++ {
				select {
				case <-stop:
					return
				default:
				}
				plugin.gateway.InterceptRequest(pluginapi.RequestInterceptRequest{RequestID: fmt.Sprintf("%d-%d", worker, index), Body: []byte(`{"input":"x"}`)})
			}
		}()
	}
	// The waits read the counts, not the clock, so a slow runner only makes
	// the test take longer.
	totals := func() stats.Totals { return plugin.gateway.metrics.Snapshot(0).Totals }
	waitUntil(t, "requests that run", func() bool { return totals().RequestsScanned >= 100 })
	reconfigure(t, plugin, "key_file: /nonexistent/key\n"+webhookLines(server.URL))
	waitUntil(t, "requests that the broken settings block", func() bool { return totals().Blocked["secretguard_internal"] >= 1000 })
	stopWorkers()
	reconfigure(t, plugin, goodSettings)
	restored := server.waitFor(t, notify.ProtectionRestored)
	var details struct {
		BlockedRequests uint64 `json:"blocked_requests"`
	}
	_ = json.Unmarshal(restored.Details, &details)
	blocked := status(t, plugin).Counters.Blocked["secretguard_internal"]
	if blocked == 0 || details.BlockedRequests != blocked {
		t.Fatalf("protection_restored counts %d blocked requests, the plugin blocked %d", details.BlockedRequests, blocked)
	}
}

// waitUntil waits until done is true, for at most 10 seconds.
func waitUntil(t *testing.T, what string, done func() bool) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); !done(); time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
	}
}

func TestExposedActionNeedsTheList(t *testing.T) {
	now := time.Now()
	exposed := func(index int) redact.Secret {
		return redact.Secret{ID: fmt.Sprintf("id-%d", index), Rule: "gitleaks/github-pat", Placeholder: fmt.Sprintf("[[SECRET_%d]]", index), ExposedIn: []string{"thinking"}}
	}
	// The secret that the list missed comes after the listed items, so only
	// the batch knows about it.
	batch := func(missed bool) notify.Event {
		server := newWebhookServer(t)
		notifier := notify.New(notify.Source{}, time.Now)
		notifier.Configure([]notify.Webhook{{URL: server.URL}})
		watcher := newAlerts(notifier, time.Now)
		for index := range listedItems + 2 {
			watcher.scanned([]redact.Secret{exposed(index)}, !(missed && index == listedItems+1))
		}
		event := exposedEvent(now, batchWindow{}, watcher.exposed, watcher.exposedCount, !watcher.exposedUnlisted)
		notifier.Close(time.Second)
		return event
	}
	if listed := batch(false); !strings.Contains(listed.Action, "Search a placeholder in Recent secrets") {
		t.Fatalf("listed action = %q", listed.Action)
	}
	if unlisted := batch(true); strings.Contains(unlisted.Action, "Search a placeholder") || !strings.Contains(unlisted.Action, "turn on show_recent_secrets") {
		t.Fatalf("an action must not send a person to a list that does not have the secret: %q", unlisted.Action)
	}
	if normal := memoryEvent(now, false, 1, 4); normal.Text == "" {
		t.Fatal("memory_normal needs its effect")
	}
}

func TestValuesNotReplacedNameEachValue(t *testing.T) {
	now := time.Now()
	values := []missedValue{
		{ID: "ABCD2345", Rule: "secretguard-watch/high-entropy", Reason: "watch", Masked: endsOf("k7Qz9mXv2LpR8wTn4YbH6cJd")},
		{ID: "EFGH2345", Rule: "secretguard-watch/assignment", Reason: "watch", KeyName: "DB_PASSWORD", Masked: endsOf("short")},
		{ID: "IJKL2345", Rule: "secretguard-watch/assignment", Reason: "watch", Masked: endsOf("-----BEGIN PRIVATE KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----")},
	}
	event := missedEvent(now, batchWindow{}, values, len(values))
	if !strings.Contains(event.Action, "Search each ID in Recent secrets") {
		t.Fatalf("action = %q", event.Action)
	}
	names := []string{"ID ABCD2345", "DB_PASSWORD · ID EFGH2345", "ID IJKL2345"}
	plain := []string{"secretguard-watch/high-entropy: watch rule only", "secretguard-watch/assignment: watch rule only", "secretguard-watch/assignment: watch rule only"}
	masked := []string{
		"k7Q…cJd, 24 characters · secretguard-watch/high-entropy: watch rule only",
		"not shown, 5 characters · secretguard-watch/assignment: watch rule only",
		"not shown, 60 characters · secretguard-watch/assignment: watch rule only",
	}
	for index, field := range event.Fields {
		if field.Name != names[index] || field.Value != plain[index] {
			t.Errorf("field %d = %+v", index, field)
		}
		if withEnds := event.WithMasks.Fields[index]; withEnds.Name != names[index] || withEnds.Value != masked[index] {
			t.Errorf("masked field %d = %+v", index, withEnds)
		}
	}
	// The variant of a webhook holds no other variant, so the queue of a
	// webhook that does not show masked values never holds them.
	for _, webhook := range []notify.Webhook{{}, {ShowMaskedValues: true}} {
		sent := event.For(webhook)
		details, _ := json.Marshal(sent.Details)
		if sent.WithMasks != nil || strings.Contains(string(details), `"masked"`) != webhook.ShowMaskedValues {
			t.Fatalf("event for %+v: %s", webhook, details)
		}
	}
	if values[0].Masked == nil {
		t.Fatal("the event must not change the values of the batch")
	}
}

func TestNotSecretValuesGetNoEvent(t *testing.T) {
	server := newWebhookServer(t)
	plugin := NewPlugin()
	register(t, plugin, "key_file: "+writeKey(t, strings.Repeat("0f", 32))+"\nshow_recent_secrets: true\n"+webhookLines(server.URL))
	body := []byte(`{"input":"DB_PASSWORD=CorrectHorseStaple"}`)
	intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: "first", Body: body})
	list, _ := recentList(t, plugin)
	if len(list.Items) != 1 || !plugin.gateway.recent.Dismiss(list.Items[0].ID) {
		t.Fatalf("items = %+v", list.Items)
	}
	// The alerts of a new run have not sent the value yet.
	plugin.gateway.alerts = newAlerts(plugin.gateway.notifier, time.Now)
	intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: "second", Body: body})
	plugin.gateway.alerts.flush(true)
	plugin.gateway.notifier.Close(time.Second)
	if types := server.types(); len(types) != 0 {
		t.Fatalf("a value marked as not secret sent %v", types)
	}
}
