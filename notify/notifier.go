package notify

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	// queueLength is the number of events that wait for one webhook. Past it,
	// new events are dropped and counted: a webhook that is down must not
	// grow the memory of the plugin.
	queueLength = 100
	// attemptTimeout bounds one request to a webhook.
	attemptTimeout = 10 * time.Second
	// maxRetryAfter bounds the wait that a Retry-After header asks for.
	maxRetryAfter = time.Minute
	// maxAnswer is the part of an error answer that the status shows.
	maxAnswer = 200
)

// retryDelays are the waits before each new attempt after a failure that may
// pass, such as a timeout, a 429, or a 5xx answer.
var retryDelays = []time.Duration{2 * time.Second, 10 * time.Second, 30 * time.Second}

// Delivery is the state of one webhook for the status page. URL shows only
// the scheme and host.
type Delivery struct {
	URL              string     `json:"url"`
	Format           string     `json:"format"`
	Events           []string   `json:"events"`
	ShowMaskedValues bool       `json:"show_masked_values"`
	Sent             uint64     `json:"sent"`
	Failed           uint64     `json:"failed"`
	Dropped          uint64     `json:"dropped"`
	Queued           int        `json:"queued"`
	LastSentAt       *time.Time `json:"last_sent_at"`
	LastError        string     `json:"last_error"`
	LastErrorAt      *time.Time `json:"last_error_at"`
}

// Notifier sends events to the webhooks of the settings. It is safe for
// concurrent use. Send never waits for a webhook.
type Notifier struct {
	source Source
	client *http.Client
	now    func() time.Time
	// delays are the waits before new attempts, retryDelays outside tests.
	delays []time.Duration

	mu      sync.Mutex
	targets []*target
}

// target is one webhook with its queue and worker.
type target struct {
	webhook Webhook
	queue   chan Event
	context context.Context
	cancel  context.CancelFunc
	done    chan struct{}

	mu    sync.Mutex
	state Delivery
}

// New returns a Notifier with no webhooks.
func New(source Source, now func() time.Time) *Notifier {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	return &Notifier{
		source: source,
		now:    now,
		delays: retryDelays,
		client: &http.Client{
			Transport: transport,
			// A webhook does not redirect. A redirect would send the event to
			// a place that the settings do not name.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// Configure sets the webhooks. A webhook that stays the same keeps its queue
// and its counts. A removed webhook drops the events that wait for it.
func (n *Notifier) Configure(webhooks []Webhook) {
	n.mu.Lock()
	defer n.mu.Unlock()
	next := make([]*target, 0, len(webhooks))
	for _, webhook := range webhooks {
		index := slices.IndexFunc(n.targets, func(existing *target) bool { return sameWebhook(existing.webhook, webhook) })
		if index >= 0 {
			next = append(next, n.targets[index])
			continue
		}
		next = append(next, n.start(webhook))
	}
	for _, old := range n.targets {
		if !slices.Contains(next, old) {
			old.cancel()
			close(old.queue)
		}
	}
	n.targets = next
}

func sameWebhook(left, right Webhook) bool {
	return left.URL == right.URL && left.Format == right.Format && slices.Equal(left.Events, right.Events) && left.ShowMaskedValues == right.ShowMaskedValues
}

// start runs the worker of a new webhook. The caller holds mu.
func (n *Notifier) start(webhook Webhook) *target {
	webhook.Events = slices.Clone(webhook.Events)
	work, cancel := context.WithCancel(context.Background())
	created := &target{
		webhook: webhook,
		queue:   make(chan Event, queueLength),
		context: work,
		cancel:  cancel,
		done:    make(chan struct{}),
	}
	format := webhook.Format
	if format == "" {
		format = FormatJSON
	}
	events := webhook.Events
	if events == nil {
		events = []string{}
	}
	created.state = Delivery{URL: MaskedURL(webhook.URL), Format: format, Events: events, ShowMaskedValues: webhook.ShowMaskedValues}
	go n.run(created)
	return created
}

// Send queues an event for each webhook that wants its type.
func (n *Notifier) Send(event Event) {
	n.mu.Lock()
	defer n.mu.Unlock()
	for _, current := range n.targets {
		if !current.webhook.Wants(event.Type) {
			continue
		}
		select {
		case current.queue <- event.For(current.webhook):
		default:
			current.mu.Lock()
			current.state.Dropped++
			current.mu.Unlock()
		}
	}
}

// Close sends the events that wait, for at most timeout, then stops every
// worker. Events of a later Configure go to new workers.
func (n *Notifier) Close(timeout time.Duration) {
	n.mu.Lock()
	targets := n.targets
	n.targets = nil
	for _, current := range targets {
		close(current.queue)
	}
	n.mu.Unlock()
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	for _, current := range targets {
		select {
		case <-current.done:
		case <-deadline.C:
			for _, late := range targets {
				late.cancel()
			}
			<-current.done
		}
	}
	for _, current := range targets {
		current.cancel()
		<-current.done
	}
}

// Status returns the state of each webhook, in the order of the settings.
func (n *Notifier) Status() []Delivery {
	n.mu.Lock()
	defer n.mu.Unlock()
	deliveries := make([]Delivery, 0, len(n.targets))
	for _, current := range n.targets {
		current.mu.Lock()
		state := current.state
		state.Events = slices.Clone(state.Events)
		state.Queued = len(current.queue)
		current.mu.Unlock()
		deliveries = append(deliveries, state)
	}
	return deliveries
}

// Test sends a test event to a webhook once, without a retry, and returns
// what went wrong, or "".
func (n *Notifier) Test(ctx context.Context, webhook Webhook) string {
	event := Event{
		Type:     Test,
		Severity: Info,
		Time:     n.now(),
		Title:    "Test message",
		Text:     "This webhook receives SecretGuard events.",
	}
	err := n.deliver(ctx, webhook, event, nil)
	if err == nil {
		return ""
	}
	return redactURL(err.Error(), webhook.URL)
}

func (n *Notifier) run(current *target) {
	defer close(current.done)
	for event := range current.queue {
		if current.context.Err() != nil {
			current.mu.Lock()
			current.state.Dropped++
			current.mu.Unlock()
			continue
		}
		err := n.deliver(current.context, current.webhook, event, n.delays)
		now := n.now()
		current.mu.Lock()
		if err == nil {
			current.state.Sent++
			current.state.LastSentAt = &now
		} else {
			current.state.Failed++
			current.state.LastError = redactURL(err.Error(), current.webhook.URL)
			current.state.LastErrorAt = &now
		}
		current.mu.Unlock()
	}
}

// deliveryError is a failed attempt. retry tells that a later attempt may
// work, and after is the wait that the webhook asked for.
type deliveryError struct {
	message string
	retry   bool
	after   time.Duration
}

func (err *deliveryError) Error() string {
	return err.message
}

// deliver sends an event, with a new attempt after each wait of delays while
// a failure may pass.
func (n *Notifier) deliver(ctx context.Context, webhook Webhook, event Event, delays []time.Duration) error {
	body, err := Payload(webhook.Format, event, n.source)
	if err != nil {
		return err
	}
	for attempt := 0; ; attempt++ {
		err := n.post(ctx, webhook.URL, body)
		var failure *deliveryError
		if err == nil || !errors.As(err, &failure) || !failure.retry || attempt >= len(delays) {
			return err
		}
		wait := delays[attempt]
		if failure.after > 0 {
			wait = failure.after
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return err
		case <-timer.C:
		}
	}
}

func (n *Notifier) post(ctx context.Context, target string, body []byte) error {
	attempt, cancel := context.WithTimeout(ctx, attemptTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(attempt, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return &deliveryError{message: "the URL is not valid"}
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "secretguard/"+n.source.Version)
	response, err := n.client.Do(request)
	if err != nil {
		return &deliveryError{message: describe(err), retry: ctx.Err() == nil}
	}
	defer response.Body.Close()
	answer, _ := io.ReadAll(io.LimitReader(response.Body, 4*maxAnswer))
	if response.StatusCode >= 200 && response.StatusCode < 300 {
		return nil
	}
	message := "the webhook answered " + response.Status
	if response.StatusCode >= 300 && response.StatusCode < 400 {
		message += ", and the plugin does not follow redirects"
	} else if text := plainText(answer); text != "" {
		message += ": " + text
	}
	return &deliveryError{
		message: message,
		retry:   response.StatusCode == http.StatusTooManyRequests || response.StatusCode >= 500,
		after:   retryAfter(response.Header.Get("Retry-After"), n.now()),
	}
}

// describe returns the cause of a failed request without the URL, which
// holds the token of the webhook.
func describe(err error) string {
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Sprintf("no answer within %d seconds", int(attemptTimeout/time.Second))
	}
	if errors.Is(err, context.Canceled) {
		return "the plugin stopped before the webhook answered"
	}
	var urlError *url.Error
	if errors.As(err, &urlError) {
		return urlError.Err.Error()
	}
	return err.Error()
}

// redactURL replaces the webhook URL in a message with its masked form.
func redactURL(message, target string) string {
	if target == "" {
		return message
	}
	return strings.ReplaceAll(message, target, MaskedURL(target))
}

// retryAfter reads a Retry-After header: seconds, or an HTTP date. It
// returns 0 for a header that it cannot read, or a time that passed.
func retryAfter(header string, now time.Time) time.Duration {
	header = strings.TrimSpace(header)
	var wait time.Duration
	if seconds, err := strconv.ParseFloat(header, 64); err == nil {
		// The seconds are bounded first: a large value would overflow a
		// Duration. NaN is not above 0, so it gives no wait.
		switch {
		case seconds >= maxRetryAfter.Seconds():
			wait = maxRetryAfter
		case seconds > 0:
			wait = time.Duration(seconds * float64(time.Second))
		}
	} else if at, err := http.ParseTime(header); err == nil {
		wait = at.Sub(now)
	}
	return min(max(wait, 0), maxRetryAfter)
}

// plainText makes an answer body fit one line of the status page.
func plainText(raw []byte) string {
	text := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			return ' '
		}
		return r
	}, string(bytes.ToValidUTF8(raw, []byte("?"))))
	return cut(strings.Join(strings.Fields(text), " "), maxAnswer)
}
