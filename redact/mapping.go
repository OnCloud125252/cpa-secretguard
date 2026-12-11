package redact

import (
	"fmt"
	"sort"
	"strings"

	ahocorasick "github.com/BobuSumisu/aho-corasick"
)

// Mapping holds the secrets of one request and their placeholders. Keep it only
// until the response to that request is complete: the next request carries the
// full history again, so its secrets are detected again and get the same
// placeholders. A Mapping is read-only and safe for concurrent use.
type Mapping struct {
	tokens map[string]string // placeholder -> value
}

// Len returns the number of secrets in the mapping.
func (m *Mapping) Len() int {
	if m == nil {
		return 0
	}
	values := make(map[string]bool, len(m.tokens))
	for _, value := range m.tokens {
		values[value] = true
	}
	return len(values)
}

// RestoreResult describes one restored response.
type RestoreResult struct {
	Body []byte
	// Restored counts placeholders put back. Unknown counts placeholders that are
	// not in the mapping, for example ones the model changed or copied from
	// history that is no longer in the request.
	Restored, Unknown int
}

// RestoreJSON puts the secrets back into a JSON response. Opaque values, such as
// thinking text, keep their placeholders.
func (m *Mapping) RestoreJSON(body []byte) (RestoreResult, error) {
	if !strings.Contains(string(body), placeholderPrefix) {
		return RestoreResult{Body: body}, nil
	}
	document, err := parseDocument(body)
	if err != nil {
		return RestoreResult{Body: body}, err
	}
	restored, unknown := 0, 0
	out, _, err := document.rewrite(func(value string) (string, bool) {
		replaced, done, missing := m.restoreValue(value)
		restored += done
		unknown += missing
		return replaced, done > 0
	})
	if err != nil {
		return RestoreResult{Body: body}, err
	}
	return RestoreResult{Body: out, Restored: restored, Unknown: unknown}, nil
}

// restoreValue restores one string. A string that holds JSON, such as tool call
// arguments, is restored value by value, so a secret with quotes or line breaks
// is escaped and the inner JSON stays valid.
func (m *Mapping) restoreValue(value string) (string, int, int) {
	if !strings.Contains(value, placeholderPrefix) {
		return value, 0, 0
	}
	trimmed := strings.TrimSpace(value)
	if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
		if inner, err := parseDocument([]byte(value)); err == nil {
			restored, unknown := 0, 0
			out, _, err := inner.rewrite(func(innerValue string) (string, bool) {
				replaced, done, missing := m.restoreValue(innerValue)
				restored += done
				unknown += missing
				return replaced, done > 0
			})
			if err == nil {
				return string(out), restored, unknown
			}
		}
	}
	return m.RestoreText(value)
}

// RestoreText puts the secrets back into plain text, such as one streamed text
// delta. It returns the text and the restored and unknown placeholder counts.
func (m *Mapping) RestoreText(text string) (string, int, int) {
	return m.restore(text, false)
}

// restore replaces placeholders. With escape, each value is written as the
// inside of a JSON string literal, for text that is itself a piece of JSON
// source, such as streamed tool call arguments.
func (m *Mapping) restore(text string, escape bool) (string, int, int) {
	if !strings.Contains(text, placeholderPrefix) {
		return text, 0, 0
	}
	restored, unknown := 0, 0
	out := PlaceholderPattern.ReplaceAllStringFunc(text, func(placeholder string) string {
		if m != nil {
			if value, ok := m.tokens[placeholder]; ok {
				restored++
				if escape {
					encoded, err := encodeString(value)
					if err == nil {
						return string(encoded[1 : len(encoded)-1])
					}
				}
				return value
			}
		}
		unknown++
		return placeholder
	})
	return out, restored, unknown
}

// Merge returns a mapping with the secrets of both. One request can be redacted
// more than once: before and after credential selection, and once per turn on a
// WebSocket session. A placeholder that stands for two values is an error.
func (m *Mapping) Merge(other *Mapping) (*Mapping, error) {
	if other.Len() == 0 {
		return m, nil
	}
	if m.Len() == 0 {
		return other, nil
	}
	merged := &Mapping{tokens: make(map[string]string, len(m.tokens)+len(other.tokens))}
	for placeholder, value := range m.tokens {
		merged.tokens[placeholder] = value
	}
	for placeholder, value := range other.tokens {
		if existing, ok := merged.tokens[placeholder]; ok && existing != value {
			return nil, fmt.Errorf("%w: one placeholder stands for two secrets in one request", ErrInternal)
		}
		merged.tokens[placeholder] = value
	}
	return merged, nil
}

// matcher finds a fixed set of values in a text in one pass.
type matcher struct {
	trie         *ahocorasick.Trie
	values       []string
	placeholders []string
}

func newMatcher(placeholders map[string]string) *matcher {
	values := make([]string, 0, len(placeholders))
	for value := range placeholders {
		values = append(values, value)
	}
	sort.Strings(values)
	ordered := make([]string, len(values))
	for i, value := range values {
		ordered[i] = placeholders[value]
	}
	return &matcher{
		trie:         ahocorasick.NewTrieBuilder().AddStrings(values).Build(),
		values:       values,
		placeholders: ordered,
	}
}

// replace swaps every value in text for its placeholder. Where matches overlap,
// the leftmost match wins, then the longest.
func (m *matcher) replace(text string) (string, int) {
	if len(m.values) == 0 {
		return text, 0
	}
	type span struct{ start, end, index int }
	var spans []span
	m.trie.Walk([]byte(text), func(end, length, pattern int64) bool {
		start := int(end - length + 1)
		spans = append(spans, span{start: start, end: start + int(length), index: int(pattern)})
		return true
	})
	if len(spans) == 0 {
		return text, 0
	}
	sort.Slice(spans, func(i, j int) bool {
		if spans[i].start != spans[j].start {
			return spans[i].start < spans[j].start
		}
		return spans[i].end > spans[j].end
	})
	out := make([]byte, 0, len(text))
	cursor, count := 0, 0
	for _, item := range spans {
		if item.start < cursor {
			continue
		}
		out = append(out, text[cursor:item.start]...)
		out = append(out, m.placeholders[item.index]...)
		cursor = item.end
		count++
	}
	out = append(out, text[cursor:]...)
	return string(out), count
}
