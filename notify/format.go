package notify

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// The payload formats of a webhook.
const (
	FormatJSON    = "json"
	FormatDiscord = "discord"
	FormatSlack   = "slack"
)

// formats are the payload formats.
var formats = []string{FormatJSON, FormatDiscord, FormatSlack}

// Source names the plugin that sends an event, so one channel can take the
// events of several CLIProxyAPI hosts.
type Source struct {
	Host    string
	Version string
}

// Payload returns the request body of an event in a format.
func Payload(format string, event Event, source Source) ([]byte, error) {
	switch format {
	case "", FormatJSON:
		return genericPayload(event, source)
	case FormatDiscord:
		return discordPayload(event, source)
	case FormatSlack:
		return slackPayload(event, source)
	}
	return nil, fmt.Errorf("unknown format %q", format)
}

type generic struct {
	Type     string    `json:"type"`
	Severity Severity  `json:"severity"`
	Time     time.Time `json:"time"`
	Title    string    `json:"title"`
	Text     string    `json:"text"`
	Action   string    `json:"action"`
	Plugin   string    `json:"plugin"`
	Version  string    `json:"version"`
	Host     string    `json:"host"`
	Details  any       `json:"details"`
}

func genericPayload(event Event, source Source) ([]byte, error) {
	details := event.Details
	if details == nil {
		details = struct{}{}
	}
	return json.Marshal(generic{
		Type:     event.Type,
		Severity: event.Severity,
		Time:     event.Time.UTC(),
		Title:    event.Title,
		Text:     event.Text,
		Action:   event.Action,
		Plugin:   "secretguard",
		Version:  source.Version,
		Host:     source.Host,
		Details:  details,
	})
}

// footer names the sender in the chat formats.
func footer(source Source) string {
	text := "secretguard " + source.Version
	if source.Host != "" {
		text += " on " + source.Host
	}
	return text
}

// Discord limits, from its documentation of embeds.
const (
	discordTitle       = 256
	discordDescription = 4096
	discordFieldName   = 256
	discordFieldValue  = 1024
	discordFields      = 25
	discordFooter      = 2048
	discordEmbedTotal  = 6000
)

// discordGap ends a text with an empty line.
const discordGap = "\n\u200b"

// embedLength counts the characters that Discord counts against the limit of
// an embed.
func embedLength(embed discordEmbed) int {
	total := utf8.RuneCountInString(embed.Title) + utf8.RuneCountInString(embed.Description) + utf8.RuneCountInString(embed.Footer.Text)
	for _, field := range embed.Fields {
		total += utf8.RuneCountInString(field.Name) + utf8.RuneCountInString(field.Value)
	}
	return total
}

var discordColors = map[Severity]int{Critical: 0xd92d20, Warning: 0xf79009, Info: 0x2e90fa}

type discordMessage struct {
	Username string `json:"username"`
	// AllowedMentions is empty, so text such as @everyone in an error message
	// never pings a channel.
	AllowedMentions struct {
		Parse []string `json:"parse"`
	} `json:"allowed_mentions"`
	Embeds []discordEmbed `json:"embeds"`
}

type discordEmbed struct {
	Title       string         `json:"title"`
	Description string         `json:"description,omitempty"`
	Color       int            `json:"color"`
	Timestamp   string         `json:"timestamp"`
	Fields      []discordField `json:"fields,omitempty"`
	Footer      struct {
		Text string `json:"text"`
	} `json:"footer"`
}

type discordField struct {
	Name   string `json:"name"`
	Value  string `json:"value"`
	Inline bool   `json:"inline"`
}

func discordPayload(event Event, source Source) ([]byte, error) {
	message := discordMessage{Username: "secretguard"}
	message.AllowedMentions.Parse = []string{}
	description := cut(discordEscape(event.Text), discordDescription/2)
	if event.Action != "" {
		description += "\n\n**To do:** " + cut(discordEscape(event.Action), discordDescription/2-32)
	}
	embed := discordEmbed{
		Title:       cut(event.Title, discordTitle),
		Description: strings.TrimSpace(description),
		Color:       discordColors[event.Severity],
		Timestamp:   event.Time.UTC().Format(time.RFC3339),
	}
	embed.Footer.Text = cut(footer(source), discordFooter)
	// The callers end a long list with its count, so the limit on the number
	// of fields is only a guard.
	for index, field := range event.Fields {
		if index == discordFields {
			break
		}
		// The value is cut before it gets its markup, so a code span keeps
		// its closing backtick. A gap can follow the value.
		limit := discordFieldValue - len(discordGap)
		var value string
		switch {
		case !field.Time.IsZero():
			// Discord shows the time and how long ago it was, in the time
			// zone of each reader.
			value = fmt.Sprintf("<t:%d:f> (<t:%d:R>)", field.Time.Unix(), field.Time.Unix())
		case field.Code:
			value = codeSpan(nonEmpty(field.Value), limit)
		default:
			value = cut(discordEscape(nonEmpty(field.Value)), limit)
		}
		embed.Fields = append(embed.Fields, discordField{
			Name:   cut(field.Name, discordFieldName),
			Value:  value,
			Inline: field.Short,
		})
	}
	// The whole embed must stay within its limit: the last fields go first.
	spaced := withGaps(embed)
	for len(embed.Fields) > 0 && embedLength(spaced) > discordEmbedTotal {
		embed.Fields = embed.Fields[:len(embed.Fields)-1]
		spaced = withGaps(embed)
	}
	message.Embeds = []discordEmbed{spaced}
	return json.Marshal(message)
}

// withGaps puts an empty line after the description and after each row of
// fields but the last, which the footer follows. Discord trims empty lines
// at the end of a text, so each gap is a line with a zero-width space.
func withGaps(embed discordEmbed) discordEmbed {
	if len(embed.Fields) == 0 {
		return embed
	}
	if embed.Description != "" {
		embed.Description += discordGap
	}
	fields := slices.Clone(embed.Fields)
	for index := range fields[:len(fields)-lastRow(fields)] {
		fields[index].Value += discordGap
	}
	embed.Fields = fields
	return embed
}

// lastRow counts the fields of the last row. Discord puts at most 3 inline
// fields in a row, and a field that is not inline in a row of its own.
func lastRow(fields []discordField) int {
	inline := 0
	for index := len(fields) - 1; index >= 0 && fields[index].Inline; index-- {
		inline++
	}
	switch {
	case inline == 0:
		return 1
	case inline%3 == 0:
		return 3
	default:
		return inline % 3
	}
}

// Slack limits, from its documentation of blocks.
const (
	slackHeader     = 150
	slackTextLimit  = 3000
	slackFieldText  = 2000
	slackFieldName  = 200
	slackFields     = 10
	slackFieldBlock = 5
)

var slackMarks = map[Severity]string{Critical: ":red_circle:", Warning: ":large_orange_circle:", Info: ":large_blue_circle:"}

type slackMessage struct {
	// Text is the fallback for notifications.
	Text   string       `json:"text"`
	Blocks []slackBlock `json:"blocks"`
}

type slackBlock struct {
	Type     string      `json:"type"`
	Text     *slackText  `json:"text,omitempty"`
	Fields   []slackText `json:"fields,omitempty"`
	Elements []slackText `json:"elements,omitempty"`
}

type slackText struct {
	Type  string `json:"type"`
	Text  string `json:"text"`
	Emoji bool   `json:"emoji,omitempty"`
}

func slackPayload(event Event, source Source) ([]byte, error) {
	title := cut(slackMarks[event.Severity]+" "+event.Title, slackHeader)
	message := slackMessage{
		Text:   cut(event.Title, slackTextLimit),
		Blocks: []slackBlock{{Type: "header", Text: &slackText{Type: "plain_text", Text: title, Emoji: true}}},
	}
	text := slackEscape(event.Text)
	if event.Action != "" {
		text += "\n\n*To do:* " + slackEscape(event.Action)
	}
	if text = strings.TrimSpace(text); text != "" {
		message.Blocks = append(message.Blocks, slackBlock{Type: "section", Text: &slackText{Type: "mrkdwn", Text: cut(text, slackTextLimit)}})
	}
	// A section holds at most 10 fields, and a message at most 50 blocks.
	// The callers end a long list with its count, so the limit on the number
	// of fields is only a guard.
	var fields []slackText
	for index, field := range event.Fields {
		if index == slackFields*slackFieldBlock {
			break
		}
		name := "*" + cut(slackEscape(field.Name), slackFieldName) + "*\n"
		// The value is cut before it gets its markup, so a code span keeps
		// its closing backtick.
		limit := slackFieldText - len(name)
		var value string
		switch {
		case !field.Time.IsZero():
			value = slackDate(field.Time)
		case field.Code:
			value = codeSpan(slackEscape(nonEmpty(field.Value)), limit)
		default:
			value = cut(slackEscape(nonEmpty(field.Value)), limit)
		}
		fields = append(fields, slackText{Type: "mrkdwn", Text: name + value})
	}
	for start := 0; start < len(fields); start += slackFields {
		message.Blocks = append(message.Blocks, slackBlock{Type: "section", Fields: fields[start:min(start+slackFields, len(fields))]})
	}
	context := fmt.Sprintf("%s · %s · %s", event.Severity, slackEscape(footer(source)), slackDate(event.Time))
	message.Blocks = append(message.Blocks, slackBlock{Type: "context", Elements: []slackText{{Type: "mrkdwn", Text: context}}})
	return json.Marshal(message)
}

// slackDate shows a time in the time zone of each reader.
func slackDate(at time.Time) string {
	return fmt.Sprintf("<!date^%d^{date_short_pretty} {time}|%s>", at.Unix(), at.UTC().Format(time.RFC3339))
}

// slackEscape escapes the 3 characters that Slack reads as markup: links,
// mentions such as <!channel>, and entities.
func slackEscape(text string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(text)
}

// discordEscape keeps mentions and markdown out of a text of the plugin, such
// as an error message.
func discordEscape(text string) string {
	return strings.NewReplacer(
		`\`, `\\`, "*", `\*`, "_", `\_`, "~", `\~`, "`", "\\`", "|", `\|`, ">", `\>`, "#", `\#`, "@", "@\u200b",
	).Replace(text)
}

// codeSpan shows text as code, within limit bytes. A backtick in the text
// would end the span, so it becomes a similar quote.
func codeSpan(text string, limit int) string {
	return "`" + cut(strings.ReplaceAll(text, "`", "ˋ"), limit-2) + "`"
}

func nonEmpty(text string) string {
	if strings.TrimSpace(text) == "" {
		return "-"
	}
	return text
}

// cut shortens text to at most limit bytes on a rune boundary, and marks the
// cut with an ellipsis.
func cut(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	const ellipsis = "…"
	end := max(0, limit-len(ellipsis))
	for end > 0 && !utf8.RuneStart(text[end]) {
		end--
	}
	return text[:end] + ellipsis
}
