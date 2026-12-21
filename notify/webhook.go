package notify

import (
	"fmt"
	"net/url"
	"slices"
	"strings"
	"unicode"
)

// Webhook is one webhook of the settings. Format is json, discord or slack,
// and json when empty. Events are the event types to send: all of them when
// empty, so a later version adds its new types. ShowMaskedValues sends the
// first and last characters of each value, as the list of recent secrets
// shows them. It is off by default: the service of the webhook keeps them.
type Webhook struct {
	URL              string   `yaml:"url" json:"url"`
	Format           string   `yaml:"format,omitempty" json:"format,omitempty"`
	Events           []string `yaml:"events,omitempty" json:"events,omitempty"`
	ShowMaskedValues bool     `yaml:"show_masked_values,omitempty" json:"show_masked_values,omitempty"`
}

// maxURLLength bounds a webhook URL.
const maxURLLength = 2048

// Problem is an error in one field of a webhook: url, format, or events.
type Problem struct {
	Field   string
	Message string
}

// Check returns the problems of one webhook.
func (webhook Webhook) Check() []Problem {
	var problems []Problem
	fail := func(field, format string, args ...any) {
		problems = append(problems, Problem{Field: field, Message: fmt.Sprintf(format, args...)})
	}
	if message := checkURL(webhook.URL); message != "" {
		fail("url", "%s", message)
	}
	if webhook.Format != "" && !slices.Contains(formats, webhook.Format) {
		fail("format", "Use %s.", strings.Join(formats, ", "))
	}
	seen := map[string]bool{}
	for index, name := range webhook.Events {
		field := fmt.Sprintf("events.%d", index)
		switch {
		case !IsEventType(name):
			fail(field, "There is no event %q. Use %s.", name, strings.Join(eventTypes, ", "))
		case seen[name]:
			fail(field, "The event %s is in the list twice.", name)
		}
		seen[name] = true
	}
	return problems
}

// checkURL returns what is wrong with a webhook URL, or "".
func checkURL(text string) string {
	if strings.TrimSpace(text) == "" {
		return "Enter the URL of the webhook."
	}
	// YAML keeps the spaces of a quoted value, and a request would then go to
	// another path.
	if strings.ContainsFunc(text, unicode.IsSpace) {
		return "Remove the spaces from the URL."
	}
	if len(text) > maxURLLength {
		return fmt.Sprintf("The URL is longer than %d characters.", maxURLLength)
	}
	parsed, err := url.Parse(text)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
		return "Enter a URL that starts with https:// or http://."
	}
	return ""
}

// CheckAll returns the problems of a list of webhooks. Field starts with the
// index of the webhook: 0.url.
func CheckAll(webhooks []Webhook) []Problem {
	var problems []Problem
	urls := map[string]bool{}
	for index, webhook := range webhooks {
		for _, problem := range webhook.Check() {
			problems = append(problems, Problem{Field: fmt.Sprintf("%d.%s", index, problem.Field), Message: problem.Message})
		}
		if urls[webhook.URL] && webhook.URL != "" {
			problems = append(problems, Problem{Field: fmt.Sprintf("%d.url", index), Message: "Another webhook has this URL."})
		}
		urls[webhook.URL] = true
	}
	return problems
}

// Wants tells whether the webhook sends events of a type.
func (webhook Webhook) Wants(eventType string) bool {
	return eventType == Test || len(webhook.Events) == 0 || slices.Contains(webhook.Events, eventType)
}

// MaskedURL shows only the scheme and host of a URL. The path of a webhook,
// such as that of Discord and Slack, holds its secret token.
func MaskedURL(text string) string {
	parsed, err := url.Parse(text)
	if err != nil || parsed.Host == "" {
		return "…"
	}
	masked := parsed.Scheme + "://" + parsed.Host
	if parsed.Path != "" && parsed.Path != "/" || parsed.RawQuery != "" {
		masked += "/…"
	}
	return masked
}
