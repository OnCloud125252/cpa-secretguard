package redact

import (
	"bytes"
	"encoding/json"
	"sort"
	"strconv"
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

// reasoningField returns the field name that an object "type" gives the whole
// object when it marks it as reasoning: an Anthropic thinking block, a
// Responses API reasoning item, or a Responses stream event about reasoning
// text or its summary. It returns "" for other types.
func reasoningField(value string) string {
	switch value {
	case "thinking", "redacted_thinking", "reasoning":
		return value
	}
	if strings.HasPrefix(value, "response.reasoning") {
		return "reasoning"
	}
	return ""
}

// leaf is one JSON string value.
type leaf struct {
	start, end int // literal bytes, quotes included
	// value is empty for opaque strings: they are never scanned, and decoding
	// would copy images and other large data. document.text decodes on demand.
	value  string
	opaque bool
	// field names why a leaf is opaque: the opaque key that holds it, such as
	// thinking or reasoning_content, or the reasoning object around it.
	field string
	// binary marks base64 data and data URLs, which never hold text.
	binary bool
	path   string // only with parseOptions.paths
}

// binaryKeys hold base64 data.
var binaryKeys = map[string]bool{"data": true, "b64_json": true, "partial_image_b64": true}

// text returns the decoded value of a leaf, also of an opaque one.
func (d *document) text(item leaf) string {
	if !item.opaque || item.value != "" {
		return item.value
	}
	var value string
	if json.Unmarshal(d.raw[item.start:item.end], &value) != nil {
		return ""
	}
	return value
}

// object is one JSON object, recorded only with parseOptions.paths.
type object struct {
	open  int // offset of '{'
	empty bool
}

type document struct {
	raw     []byte
	leaves  []leaf
	objects map[string]object
}

type parseOptions struct {
	// paths records the path of each leaf and object, such as
	// "choices.0.delta.content". It costs allocations, so only stream events use it.
	paths bool
}

// parseDocument lists the string values of a JSON document with their byte
// ranges. Object keys are not values and are never listed.
func parseDocument(raw []byte) (*document, error) {
	return parseDocumentWith(raw, parseOptions{})
}

func parseDocumentWith(raw []byte, options parseOptions) (*document, error) {
	if !json.Valid(raw) {
		return nil, ErrMalformedJSON
	}
	p := parser{raw: raw, paths: options.paths}
	if p.paths {
		p.objects = map[string]object{}
	}
	p.space()
	if err := p.value("", false, ""); err != nil {
		return nil, err
	}
	return &document{raw: raw, leaves: p.leaves, objects: p.objects}, nil
}

type parser struct {
	raw     []byte
	pos     int
	leaves  []leaf
	paths   bool
	objects map[string]object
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

func (p *parser) child(path, segment string) string {
	if !p.paths {
		return ""
	}
	if path == "" {
		return segment
	}
	return path + "." + segment
}

// value parses one value. field is the opaque field that holds the value, or
// empty. The input is already valid JSON, so the parser does not repeat the
// syntax checks.
func (p *parser) value(field string, binary bool, path string) error {
	switch p.raw[p.pos] {
	case '{':
		return p.object(field, binary, path)
	case '[':
		p.pos++
		for index := 0; ; index++ {
			p.space()
			if p.raw[p.pos] == ']' {
				p.pos++
				return nil
			}
			if err := p.value(field, binary, p.child(path, strconv.Itoa(index))); err != nil {
				return err
			}
			p.space()
			if p.raw[p.pos] == ',' {
				p.pos++
			}
		}
	case '"':
		start := p.pos
		if bytes.HasPrefix(p.raw[start+1:], []byte("data:")) {
			binary = true
			if field == "" {
				field = "data"
			}
		}
		if field != "" {
			p.skipString()
			p.leaves = append(p.leaves, leaf{start: start, end: p.pos, opaque: true, field: field, binary: binary, path: path})
			return nil
		}
		value, _, err := p.string()
		if err != nil {
			return err
		}
		p.leaves = append(p.leaves, leaf{start: start, end: p.pos, value: value, path: path})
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

func (p *parser) object(field string, binary bool, path string) error {
	open := p.pos
	p.pos++
	first := len(p.leaves)
	reasoning := ""
	empty := true
	for {
		p.space()
		if p.raw[p.pos] == '}' {
			p.pos++
			break
		}
		empty = false
		key, _, err := p.string()
		if err != nil {
			return err
		}
		p.space()
		p.pos++ // ':'
		p.space()
		valueStart := p.pos
		childField := field
		if childField == "" && opaqueKeys[key] {
			childField = key
		}
		if err := p.value(childField, binary || binaryKeys[key], p.child(path, key)); err != nil {
			return err
		}
		switch key {
		case "type":
			if p.raw[valueStart] == '"' {
				if found := reasoningField(p.leaves[len(p.leaves)-1].value); found != "" {
					reasoning = found
				}
			}
		case "thought":
			if bytes.Equal(p.raw[valueStart:p.pos], []byte("true")) {
				reasoning = "thought"
			}
		}
		p.space()
		if p.raw[p.pos] == ',' {
			p.pos++
		}
	}
	if reasoning != "" {
		for i := first; i < len(p.leaves); i++ {
			p.leaves[i].opaque = true
			if p.leaves[i].field == "" {
				p.leaves[i].field = reasoning
			}
		}
	}
	if p.paths {
		p.objects[path] = object{open: open, empty: empty}
	}
	return nil
}

// skipString moves past a string literal without decoding it.
func (p *parser) skipString() {
	p.pos++
	for {
		c := p.raw[p.pos]
		if c == '\\' {
			p.pos += 2
			continue
		}
		p.pos++
		if c == '"' {
			return
		}
	}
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

// edit is one change to a document: replace raw[start:end] with text.
type edit struct {
	start, end int
	text       []byte
}

// rewrite returns the document with changed string values. change reports the
// new value and whether it differs. Opaque values are never passed to change.
// Bytes outside changed values stay exactly the same.
func (d *document) rewrite(change func(value string) (string, bool)) ([]byte, int, error) {
	return d.rewriteLeaves(func(item leaf) (string, bool) { return change(item.value) }, nil)
}

// rewriteLeaves is rewrite with the whole leaf, plus extra edits such as
// inserted object members. Edits must not overlap leaves that change.
func (d *document) rewriteLeaves(change func(item leaf) (string, bool), extra []edit) ([]byte, int, error) {
	edits := append([]edit(nil), extra...)
	changed := 0
	for _, item := range d.leaves {
		if item.opaque {
			continue
		}
		replaced, ok := change(item)
		if !ok {
			continue
		}
		encoded, err := encodeString(replaced)
		if err != nil {
			return nil, 0, err
		}
		edits = append(edits, edit{start: item.start, end: item.end, text: encoded})
		changed++
	}
	if len(edits) == 0 {
		return d.raw, 0, nil
	}
	sortEdits(edits)
	out := make([]byte, 0, len(d.raw)+256)
	cursor := 0
	for _, item := range edits {
		out = append(out, d.raw[cursor:item.start]...)
		out = append(out, item.text...)
		cursor = item.end
	}
	return append(out, d.raw[cursor:]...), changed, nil
}

func sortEdits(edits []edit) {
	sort.SliceStable(edits, func(i, j int) bool { return edits[i].start < edits[j].start })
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
