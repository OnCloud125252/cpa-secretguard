package redact

import (
	"bytes"
	"encoding/json"
	"strings"
	"unicode/utf8"
)

// opaqueKeys hold values that must not change: thinking text whose signature
// the provider checks, signatures, encrypted reasoning and base64 data. Reasoning
// text is also never restored, so it only ever holds placeholders and stays safe
// to send back.
var opaqueKeys = map[string]bool{
	"thinking":             true,
	"signature":            true,
	"thinkingSignature":    true,
	"thoughtSignature":     true,
	"thought_signature":    true,
	"reasoning":            true,
	"reasoning_content":    true,
	"reasoning_text":       true,
	"reasoning_details":    true,
	"encrypted_content":    true,
	"redacted_thinking":    true,
	"data":                 true,
	"b64_json":             true,
	"partial_image_b64":    true,
	"previous_response_id": true,
}

// reasoningTypes mark whole objects as reasoning, such as an Anthropic thinking
// block or a Responses API reasoning item and its summary.
var reasoningTypes = map[string]bool{
	"thinking":          true,
	"redacted_thinking": true,
	"reasoning":         true,
}

// leaf is one JSON string value.
type leaf struct {
	start, end int // literal bytes, quotes included
	value      string
	opaque     bool
}

type document struct {
	raw    []byte
	leaves []leaf
}

// parseDocument lists the string values of a JSON document with their byte
// ranges. Object keys are not values and are never listed.
func parseDocument(raw []byte) (*document, error) {
	if !json.Valid(raw) {
		return nil, ErrMalformedJSON
	}
	p := parser{raw: raw}
	p.space()
	if err := p.value(false); err != nil {
		return nil, err
	}
	return &document{raw: raw, leaves: p.leaves}, nil
}

type parser struct {
	raw    []byte
	pos    int
	leaves []leaf
}

func (p *parser) space() {
	for p.pos < len(p.raw) {
		switch p.raw[p.pos] {
		case ' ', '\t', '\n', '\r':
			p.pos++
		default:
			return
		}
	}
}

// value parses one value. The input is already valid JSON, so the parser does
// not repeat the syntax checks.
func (p *parser) value(opaque bool) error {
	switch p.raw[p.pos] {
	case '{':
		return p.object(opaque)
	case '[':
		p.pos++
		for {
			p.space()
			if p.raw[p.pos] == ']' {
				p.pos++
				return nil
			}
			if err := p.value(opaque); err != nil {
				return err
			}
			p.space()
			if p.raw[p.pos] == ',' {
				p.pos++
			}
		}
	case '"':
		value, start, err := p.string()
		if err != nil {
			return err
		}
		if !opaque && strings.HasPrefix(value, "data:") {
			opaque = true
		}
		p.leaves = append(p.leaves, leaf{start: start, end: p.pos, value: value, opaque: opaque})
		return nil
	default:
		for p.pos < len(p.raw) {
			switch p.raw[p.pos] {
			case ',', '}', ']', ' ', '\t', '\n', '\r':
				return nil
			}
			p.pos++
		}
		return nil
	}
}

func (p *parser) object(opaque bool) error {
	p.pos++
	first := len(p.leaves)
	reasoning := false
	for {
		p.space()
		if p.raw[p.pos] == '}' {
			p.pos++
			break
		}
		key, _, err := p.string()
		if err != nil {
			return err
		}
		p.space()
		p.pos++ // ':'
		p.space()
		valueStart := p.pos
		if err := p.value(opaque || opaqueKeys[key]); err != nil {
			return err
		}
		switch key {
		case "type":
			if p.raw[valueStart] == '"' && reasoningTypes[p.leaves[len(p.leaves)-1].value] {
				reasoning = true
			}
		case "thought":
			if bytes.Equal(p.raw[valueStart:p.pos], []byte("true")) {
				reasoning = true
			}
		}
		p.space()
		if p.raw[p.pos] == ',' {
			p.pos++
		}
	}
	if reasoning {
		for i := first; i < len(p.leaves); i++ {
			p.leaves[i].opaque = true
		}
	}
	return nil
}

// string reads a string literal at p.pos and returns its decoded value.
func (p *parser) string() (string, int, error) {
	start := p.pos
	p.pos++
	escaped := false
	for {
		c := p.raw[p.pos]
		if c == '\\' {
			escaped = true
			p.pos += 2
			continue
		}
		p.pos++
		if c == '"' {
			break
		}
	}
	literal := p.raw[start:p.pos]
	if !escaped && utf8.Valid(literal) {
		return string(literal[1 : len(literal)-1]), start, nil
	}
	var value string
	if err := json.Unmarshal(literal, &value); err != nil {
		return "", 0, ErrMalformedJSON
	}
	return value, start, nil
}

// rewrite returns the document with changed string values. change reports the
// new value and whether it differs. Opaque values are never passed to change.
// Bytes outside changed values stay exactly the same.
func (d *document) rewrite(change func(value string) (string, bool)) ([]byte, int, error) {
	var out []byte
	cursor, changed := 0, 0
	for _, item := range d.leaves {
		if item.opaque {
			continue
		}
		replaced, ok := change(item.value)
		if !ok {
			continue
		}
		if out == nil {
			out = make([]byte, 0, len(d.raw)+256)
		}
		out = append(out, d.raw[cursor:item.start]...)
		encoded, err := encodeString(replaced)
		if err != nil {
			return nil, 0, err
		}
		out = append(out, encoded...)
		cursor = item.end
		changed++
	}
	if out == nil {
		return d.raw, 0, nil
	}
	return append(out, d.raw[cursor:]...), changed, nil
}

func encodeString(value string) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buffer.Bytes(), []byte("\n")), nil
}
