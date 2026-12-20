package notify

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

var source = Source{Host: "test-host", Version: "1.2.3"}

func sampleEvent() Event {
	return Event{
		Type:     ProtectionLost,
		Severity: Critical,
		Time:     time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC),
		Title:    "secretguard blocks every request",
		Text:     "Fix the settings. @everyone <!channel> *bold*",
		Action:   "Fix the settings.",
		Fields: []Field{
			{Name: "Error", Value: "cannot read `key`", Code: true},
			{Name: "Count", Value: "3", Short: true},
			{Name: "Last seen", Time: time.Date(2026, 1, 2, 3, 0, 0, 0, time.UTC)},
		},
		Details: map[string]any{"error": "cannot read key"},
	}
}

func decode(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var value map[string]any
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatalf("payload is not JSON: %v", err)
	}
	return value
}

func TestGenericPayload(t *testing.T) {
	raw, err := Payload("", sampleEvent(), source)
	if err != nil {
		t.Fatal(err)
	}
	value := decode(t, raw)
	if value["type"] != ProtectionLost || value["severity"] != "critical" || value["host"] != "test-host" || value["version"] != "1.2.3" {
		t.Fatalf("payload = %s", raw)
	}
	if value["action"] != "Fix the settings." {
		t.Fatalf("payload = %s", raw)
	}
	if value["time"] != "2026-01-02T03:04:05Z" || value["details"].(map[string]any)["error"] != "cannot read key" {
		t.Fatalf("payload = %s", raw)
	}
	event := sampleEvent()
	event.Details = nil
	raw, _ = Payload(FormatJSON, event, source)
	if !strings.Contains(string(raw), `"details":{}`) {
		t.Fatalf("details without a value must be an object: %s", raw)
	}
}

func TestDiscordPayload(t *testing.T) {
	raw, err := Payload(FormatDiscord, sampleEvent(), source)
	if err != nil {
		t.Fatal(err)
	}
	value := decode(t, raw)
	if parse := value["allowed_mentions"].(map[string]any)["parse"].([]any); len(parse) != 0 {
		t.Fatalf("mentions must be off: %s", raw)
	}
	embed := value["embeds"].([]any)[0].(map[string]any)
	description := embed["description"].(string)
	if strings.Contains(description, "@everyone") || !strings.Contains(description, `\*bold\*`) {
		t.Fatalf("description is not escaped: %q", description)
	}
	fields := embed["fields"].([]any)
	if got := fields[0].(map[string]any)["value"]; got != "`cannot read ˋkeyˋ`\n\u200b" {
		t.Fatalf("code field = %q", got)
	}
	if !strings.HasSuffix(description, "*bold\\*\n\n**To do:** Fix the settings.\n\u200b") {
		t.Fatalf("the action needs a gap before it, and the fields a gap after it: %q", description)
	}
	if got := fields[1].(map[string]any)["value"]; got != "3\n\u200b" {
		t.Fatalf("a row before the last needs a gap: %q", got)
	}
	event := sampleEvent()
	event.Fields = nil
	raw, _ = Payload(FormatDiscord, event, source)
	var bare discordMessage
	_ = json.Unmarshal(raw, &bare)
	if strings.HasSuffix(bare.Embeds[0].Description, "\u200b") {
		t.Fatalf("a message without fields needs no gap: %q", bare.Embeds[0].Description)
	}
	if fields[0].(map[string]any)["inline"] != false || fields[1].(map[string]any)["inline"] != true {
		t.Fatalf("short fields must be inline: %v", fields)
	}
	// The footer follows the last row, so it needs no gap.
	if got := fields[2].(map[string]any)["value"]; got != "<t:1767322800:f> (<t:1767322800:R>)" {
		t.Fatalf("time field = %q", got)
	}
	if embed["color"].(float64) != float64(discordColors[Critical]) || embed["footer"].(map[string]any)["text"] != "secretguard 1.2.3 on test-host" {
		t.Fatalf("embed = %v", embed)
	}
}

func TestDiscordPayloadLimits(t *testing.T) {
	event := sampleEvent()
	event.Title = strings.Repeat("t", 400)
	event.Fields = nil
	for range 40 {
		event.Fields = append(event.Fields, Field{Name: "name", Value: strings.Repeat("v", 2000)})
	}
	raw, _ := Payload(FormatDiscord, event, source)
	var message discordMessage
	if err := json.Unmarshal(raw, &message); err != nil {
		t.Fatal(err)
	}
	embed := message.Embeds[0]
	if len([]rune(embed.Title)) > discordTitle || len(embed.Fields) > discordFields || embedLength(embed) > discordEmbedTotal {
		t.Fatalf("embed over the limits: title %d, fields %d, total %d", len(embed.Title), len(embed.Fields), embedLength(embed))
	}
	for _, field := range embed.Fields {
		if len(field.Value) > discordFieldValue {
			t.Fatalf("field value of %d bytes", len(field.Value))
		}
	}
}

func TestSlackPayload(t *testing.T) {
	raw, err := Payload(FormatSlack, sampleEvent(), source)
	if err != nil {
		t.Fatal(err)
	}
	var decoded slackMessage
	_ = json.Unmarshal(raw, &decoded)
	text := decoded.Blocks[1].Text.Text
	if strings.Contains(text, "<!channel>") || !strings.Contains(text, "&lt;!channel&gt;") || !strings.HasSuffix(text, "*\n\n*To do:* Fix the settings.") {
		t.Fatalf("Slack text = %s", text)
	}
	if got := decoded.Blocks[2].Fields[2].Text; got != "*Last seen*\n<!date^1767322800^{date_short_pretty} {time}|2026-01-02T03:00:00Z>" {
		t.Fatalf("Slack time field = %q", got)
	}
	value := decode(t, raw)
	blocks := value["blocks"].([]any)
	if value["text"] != "secretguard blocks every request" || blocks[0].(map[string]any)["type"] != "header" || blocks[len(blocks)-1].(map[string]any)["type"] != "context" {
		t.Fatalf("payload = %s", raw)
	}
	event := sampleEvent()
	event.Fields = nil
	for range 23 {
		event.Fields = append(event.Fields, Field{Name: "n", Value: "v"})
	}
	raw, _ = Payload(FormatSlack, event, source)
	var message slackMessage
	_ = json.Unmarshal(raw, &message)
	sections := 0
	for _, block := range message.Blocks {
		if len(block.Fields) > slackFields {
			t.Fatalf("a section has %d fields", len(block.Fields))
		}
		if len(block.Fields) > 0 {
			sections++
		}
	}
	if sections != 3 {
		t.Fatalf("23 fields in %d sections, want 3", sections)
	}
}

func TestCheck(t *testing.T) {
	problems := CheckAll([]Webhook{
		{URL: "https://example.com/hook", Format: FormatSlack, Events: []string{ProtectionLost}},
		{URL: "ftp://example.com/hook"},
		{URL: "https://example.com/hook", Format: "teams", Events: []string{"nope", MemoryHigh, MemoryHigh}},
		{},
	})
	fields := map[string]bool{}
	for _, problem := range problems {
		fields[problem.Field] = true
	}
	for _, want := range []string{"1.url", "2.url", "2.format", "2.events.0", "2.events.2", "3.url"} {
		if !fields[want] {
			t.Errorf("no problem for %s in %v", want, problems)
		}
	}
	if fields["0.url"] || fields["2.events.1"] {
		t.Errorf("unexpected problems: %v", problems)
	}
}

func TestMaskedURL(t *testing.T) {
	for input, want := range map[string]string{
		"https://discord.com/api/webhooks/1/token": "https://discord.com/…",
		"https://hooks.example.com":                "https://hooks.example.com",
		"http://user:pass@relay:8080/?token=x":     "http://relay:8080/…",
		"not a url":                                "…",
	} {
		if got := MaskedURL(input); got != want {
			t.Errorf("MaskedURL(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestWants(t *testing.T) {
	all := Webhook{URL: "https://example.com"}
	some := Webhook{URL: "https://example.com", Events: []string{MemoryHigh}}
	if !all.Wants(PluginStopped) || some.Wants(PluginStopped) || !some.Wants(MemoryHigh) || !some.Wants(Test) {
		t.Fatal("Wants does not follow the events")
	}
}

// server records the bodies that it gets and answers with the statuses of
// answers, then 204.
type server struct {
	*httptest.Server
	mu      sync.Mutex
	bodies  []string
	answers []int
	calls   atomic.Int32
}

func newServer(t *testing.T, answers ...int) *server {
	recorder := &server{answers: answers}
	recorder.Server = httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		recorder.mu.Lock()
		recorder.bodies = append(recorder.bodies, string(body))
		status := http.StatusNoContent
		if call := int(recorder.calls.Add(1)) - 1; call < len(recorder.answers) {
			status = recorder.answers[call]
		}
		recorder.mu.Unlock()
		if status == http.StatusTooManyRequests {
			writer.Header().Set("Retry-After", "0.01")
		}
		writer.WriteHeader(status)
		_, _ = writer.Write([]byte(`{"message": "Unknown Webhook"}`))
	}))
	t.Cleanup(recorder.Close)
	return recorder
}

func (s *server) received() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.bodies...)
}

func newNotifier() *Notifier {
	notifier := New(source, time.Now)
	notifier.delays = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	return notifier
}

func waitFor(t *testing.T, what string, done func() bool) {
	t.Helper()
	for range 500 {
		if done() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestSendRetriesAndCounts(t *testing.T) {
	retried := newServer(t, http.StatusBadGateway, http.StatusTooManyRequests)
	refused := newServer(t, http.StatusNotFound)
	notifier := newNotifier()
	defer notifier.Close(time.Second)
	notifier.Configure([]Webhook{{URL: retried.URL + "/hook/secret-token"}, {URL: refused.URL + "/hook/secret-token", Format: FormatDiscord}})
	notifier.Send(sampleEvent())
	waitFor(t, "both deliveries", func() bool {
		status := notifier.Status()
		return status[0].Sent == 1 && status[1].Failed == 1
	})
	if got := len(retried.received()); got != 3 {
		t.Fatalf("the webhook got %d attempts, want 3", got)
	}
	if got := len(refused.received()); got != 1 {
		t.Fatalf("a 404 got %d attempts, want 1: it does not pass", got)
	}
	status := notifier.Status()
	if status[1].LastError != `the webhook answered 404 Not Found: {"message": "Unknown Webhook"}` || status[1].LastErrorAt == nil {
		t.Fatalf("last error = %q", status[1].LastError)
	}
	if strings.Contains(status[0].URL, "secret-token") || status[0].Format != FormatJSON || status[1].Format != FormatDiscord {
		t.Fatalf("status = %+v", status)
	}
}

func TestSendFiltersEvents(t *testing.T) {
	recorder := newServer(t)
	notifier := newNotifier()
	notifier.Configure([]Webhook{{URL: recorder.URL, Events: []string{MemoryHigh}}})
	notifier.Send(sampleEvent())
	notifier.Send(Event{Type: MemoryHigh, Severity: Warning, Time: time.Now(), Title: "memory"})
	notifier.Close(time.Second)
	bodies := recorder.received()
	if len(bodies) != 1 || !strings.Contains(bodies[0], `"type":"memory_high"`) {
		t.Fatalf("bodies = %v", bodies)
	}
}

func TestNetworkErrorHidesURL(t *testing.T) {
	recorder := newServer(t)
	target := recorder.URL + "/hook/secret-token"
	recorder.Close()
	notifier := newNotifier()
	if message := notifier.Test(context.Background(), Webhook{URL: target}); message == "" || strings.Contains(message, "secret-token") {
		t.Fatalf("test message = %q", message)
	}
}

func TestQueueDropsWhenFull(t *testing.T) {
	release := make(chan struct{})
	blocking := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		<-release
		writer.WriteHeader(http.StatusNoContent)
	}))
	defer blocking.Close()
	notifier := newNotifier()
	notifier.Configure([]Webhook{{URL: blocking.URL}})
	for range queueLength + 20 {
		notifier.Send(sampleEvent())
	}
	status := notifier.Status()[0]
	close(release)
	notifier.Close(5 * time.Second)
	// The worker took one event out of the queue before the queue filled.
	if status.Dropped < 19 || status.Dropped > 20 {
		t.Fatalf("dropped %d events, want 19 or 20", status.Dropped)
	}
}

func TestConfigureKeepsSameWebhook(t *testing.T) {
	recorder := newServer(t)
	notifier := newNotifier()
	defer notifier.Close(time.Second)
	notifier.Configure([]Webhook{{URL: recorder.URL}})
	notifier.Send(sampleEvent())
	waitFor(t, "the delivery", func() bool { return notifier.Status()[0].Sent == 1 })
	notifier.Configure([]Webhook{{URL: recorder.URL}, {URL: recorder.URL + "/other"}})
	status := notifier.Status()
	if len(status) != 2 || status[0].Sent != 1 || status[1].Sent != 0 {
		t.Fatalf("status = %+v", status)
	}
	notifier.Configure(nil)
	if len(notifier.Status()) != 0 {
		t.Fatal("removed webhooks are still listed")
	}
}

func TestCloseStopsWaitingDeliveries(t *testing.T) {
	stuck := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		time.Sleep(2 * time.Second)
	}))
	defer stuck.Close()
	notifier := newNotifier()
	notifier.Configure([]Webhook{{URL: stuck.URL}})
	notifier.Send(sampleEvent())
	started := time.Now()
	notifier.Close(50 * time.Millisecond)
	if elapsed := time.Since(started); elapsed > time.Second {
		t.Fatalf("Close took %v", elapsed)
	}
	// A new configuration after Close starts new workers.
	recorder := newServer(t)
	notifier.Configure([]Webhook{{URL: recorder.URL}})
	notifier.Send(sampleEvent())
	notifier.Close(time.Second)
	if len(recorder.received()) != 1 {
		t.Fatal("the notifier does not send after Close and Configure")
	}
}

func TestRetryAfter(t *testing.T) {
	now := time.Date(2015, 10, 21, 7, 28, 0, 0, time.UTC)
	for header, want := range map[string]time.Duration{
		"":                              0,
		"2":                             2 * time.Second,
		"0.5":                           500 * time.Millisecond,
		"-3":                            0,
		"9999":                          maxRetryAfter,
		"1e300":                         maxRetryAfter,
		"9223372037":                    maxRetryAfter,
		"Inf":                           maxRetryAfter,
		"NaN":                           0,
		"soon":                          0,
		"Wed, 21 Oct 2015 07:28:30 GMT": 30 * time.Second,
		"Wed, 21 Oct 2015 07:27:00 GMT": 0,
		"Wed, 21 Oct 2015 09:00:00 GMT": maxRetryAfter,
	} {
		if got := retryAfter(header, now); got != want {
			t.Errorf("retryAfter(%q) = %v, want %v", header, got, want)
		}
	}
}

func TestLastRow(t *testing.T) {
	row := func(inline ...bool) []discordField {
		fields := make([]discordField, len(inline))
		for index, value := range inline {
			fields[index].Inline = value
		}
		return fields
	}
	for _, test := range []struct {
		fields []discordField
		want   int
	}{
		{row(false), 1},
		{row(true, false), 1},
		{row(false, true, true), 2},
		{row(true, true, true), 3},
		{row(true, true, true, true), 1},
		{row(false, true, true, true, true, true, true), 3},
	} {
		if got := lastRow(test.fields); got != test.want {
			t.Errorf("lastRow(%v) = %d, want %d", test.fields, got, test.want)
		}
	}
}

func TestLongCodeFieldsKeepTheirMarkup(t *testing.T) {
	event := sampleEvent()
	event.Fields = []Field{{Name: "Error", Value: strings.Repeat("x", 5000), Code: true}, {Name: "Next", Value: "1"}}
	raw, _ := Payload(FormatDiscord, event, source)
	var discord discordMessage
	_ = json.Unmarshal(raw, &discord)
	value := discord.Embeds[0].Fields[0].Value
	if !strings.HasPrefix(value, "`") || !strings.HasSuffix(value, "…`"+discordGap) || len(value) > discordFieldValue {
		t.Fatalf("Discord code field of %d bytes ends with %q", len(value), value[max(0, len(value)-12):])
	}
	raw, _ = Payload(FormatSlack, event, source)
	var slack slackMessage
	_ = json.Unmarshal(raw, &slack)
	text := slack.Blocks[2].Fields[0].Text
	if !strings.HasPrefix(text, "*Error*\n`") || !strings.HasSuffix(text, "…`") || len(text) > slackFieldText {
		t.Fatalf("Slack code field of %d bytes ends with %q", len(text), text[max(0, len(text)-12):])
	}
}

func TestURLChecks(t *testing.T) {
	for url, want := range map[string]string{
		"https://example.com/hook":  "",
		"http://relay:8080/hook":    "",
		" https://example.com/hook": "Remove the spaces from the URL.",
		"https://example.com/hook ": "Remove the spaces from the URL.",
		"https://example.com/a b":   "Remove the spaces from the URL.",
		// The settings page checks these the same way, in webhookUrlError.
		"HTTPS://example.com/x":                            "",
		"https://example.com/?a=%zz":                       "",
		"https://example.com/" + strings.Repeat("a", 2028): "",
		"https://example.com/" + strings.Repeat("a", 2029): "The URL is longer than 2048 characters.",
		"http:example.com":                                 "Enter a URL that starts with https:// or http://.",
		"https://example.com/%zz":                          "Enter a URL that starts with https:// or http://.",
		"https://example.com/#%zz":                         "Enter a URL that starts with https:// or http://.",
		"https://ex%zzample.com/":                          "Enter a URL that starts with https:// or http://.",
		"https://example.com/#?%zz":                        "Enter a URL that starts with https:// or http://.",
		"https://example.com/?a=%zz#ok":                    "",
		"ftp://example.com":                                "Enter a URL that starts with https:// or http://.",
		"localhost:8080":                                   "Enter a URL that starts with https:// or http://.",
		"   ":                                              "Enter the URL of the webhook.",
	} {
		if got := checkURL(url); got != want {
			t.Errorf("checkURL(%q) = %q, want %q", url, got, want)
		}
	}
}
