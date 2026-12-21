// Package notify sends events of the plugin to webhooks: as generic JSON, or
// as a Discord or Slack message. Each webhook has its own queue and worker, so
// a slow or broken webhook never holds up a request or another webhook. An
// event holds counts, rule IDs, placeholders and field names, never a whole
// secret. Only a webhook with ShowMaskedValues gets a part of one: the first
// and last characters of a value, at most a quarter of it.
package notify

import (
	"slices"
	"time"
)

// Severity tells how soon a person must act on an event.
type Severity string

const (
	// Critical: a secret is at risk now.
	Critical Severity = "critical"
	// Warning: something needs a look.
	Warning Severity = "warning"
	// Info: a problem went away, or a test.
	Info Severity = "info"
)

// The event types. A webhook subscribes to them by these names.
const (
	ProtectionLost       = "protection_lost"
	ProtectionRestored   = "protection_restored"
	SecretsSentUnchanged = "secrets_sent_unchanged"
	ValuesNotReplaced    = "values_not_replaced"
	RequestsBlocked      = "requests_blocked"
	PluginStopped        = "plugin_stopped"
	MemoryHigh           = "memory_high"
	MemoryNormal         = "memory_normal"
	// Test is the event of the test button. Every webhook gets it.
	Test = "test"
)

// eventTypes are the event types that a webhook can subscribe to, in the
// order that the settings page lists them.
var eventTypes = []string{
	ProtectionLost,
	ProtectionRestored,
	SecretsSentUnchanged,
	ValuesNotReplaced,
	RequestsBlocked,
	PluginStopped,
	MemoryHigh,
	MemoryNormal,
}

// IsEventType tells whether a webhook can subscribe to name.
func IsEventType(name string) bool {
	return slices.Contains(eventTypes, name)
}

// Field is one fact of an event, for the chat formats. Code shows the value
// as code, for names such as rule IDs that chat markup would change. Short
// puts the field beside the next one. A field with a Time shows that time in
// the time zone of each reader, in place of Value.
type Field struct {
	Name  string
	Value string
	Code  bool
	Short bool
	Time  time.Time
}

// Event is one thing that happened. Title names the fact, with its number.
// Text is one line about its effect, and Action what a person must do, empty
// when there is nothing to do. Fields repeat the main facts for the chat
// formats, and Details holds them for the generic JSON format. WithMasks is
// the same event with the first and last characters of each value, for the
// webhooks that show masked values, or nil when the event names no value.
type Event struct {
	Type      string
	Severity  Severity
	Time      time.Time
	Title     string
	Text      string
	Action    string
	Fields    []Field
	Details   any
	WithMasks *Event
}

// For returns the event that a webhook gets: with the masked values only when
// the webhook shows them. The event that it returns holds no other variant.
func (event Event) For(webhook Webhook) Event {
	if webhook.ShowMaskedValues && event.WithMasks != nil {
		event = *event.WithMasks
	}
	event.WithMasks = nil
	return event
}
