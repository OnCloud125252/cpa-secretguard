package redact

import (
	"bytes"
	"encoding/json"
	"strings"
	"sync"
)

// StreamStats counts what a StreamRestorer did.
type StreamStats struct {
	// Restored and Unknown count placeholders, as in RestoreResult.
	Restored, Unknown int
	// Held counts deltas whose end was held back because it could be the start
	// of a placeholder.
	Held int
	// Dropped counts held text that could not be delivered: the stream ended,
	// and the format gave no place to put it.
	Dropped int
	// Passthrough counts chunks that were not JSON or SSE and stayed unchanged.
	Passthrough int
}

// StreamRestorer restores placeholders in one streamed response. A model writes
// a placeholder over several deltas, so the end of a delta that could be the
// start of a placeholder is held back and put in front of the next delta of the
// same field. When that field does not continue, the held text goes out on its
// own: in a copy of its last SSE frame, or added to the next bare JSON event.
type StreamRestorer struct {
	mu        sync.Mutex
	carry     map[string]carried
	templates map[string]template
	stats     StreamStats
}

type carried struct {
	path string
	text string
}

// template is the last SSE frame of a field that holds text.
type template struct {
	header []byte // the frame's lines other than data, such as "event: ...\n"
	json   []byte
	path   string
}

// NewStreamRestorer returns a restorer for one stream.
func NewStreamRestorer() *StreamRestorer {
	return &StreamRestorer{carry: map[string]carried{}, templates: map[string]template{}}
}

// Stats returns the counts so far.
func (s *StreamRestorer) Stats() StreamStats {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stats
}

// Chunk restores one chunk with mapping. It returns the new chunk and whether
// it changed. A chunk is either bare JSON or one or more SSE frames.
func (s *StreamRestorer) Chunk(mapping *Mapping, chunk []byte) (out []byte, changed bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	defer func() {
		if recover() != nil {
			// Leave the chunk as it is: the client sees placeholders, never a
			// secret that was not in the response.
			out, changed = chunk, false
			s.stats.Passthrough++
		}
	}()
	if len(chunk) == 0 || (len(s.carry) == 0 && bytes.IndexByte(chunk, '[') < 0) {
		return chunk, false
	}
	trimmed := bytes.TrimSpace(chunk)
	if len(trimmed) > 0 && (trimmed[0] == '{' || trimmed[0] == '[') && json.Valid(trimmed) {
		processed, _, ok := s.event(mapping, trimmed, false)
		if !ok {
			return chunk, false
		}
		start := bytes.Index(chunk, trimmed)
		result := append(append(append([]byte(nil), chunk[:start]...), processed...), chunk[start+len(trimmed):]...)
		return result, !bytes.Equal(result, chunk)
	}
	if !looksLikeSSE(trimmed) {
		s.stats.Passthrough++
		return chunk, false
	}
	result := s.sse(mapping, chunk)
	return result, !bytes.Equal(result, chunk)
}

func looksLikeSSE(chunk []byte) bool {
	for _, prefix := range []string{"data:", "event:", "id:", ":"} {
		if bytes.HasPrefix(chunk, []byte(prefix)) {
			return true
		}
	}
	return bytes.Contains(chunk, []byte("\ndata:"))
}

// sse processes each frame. Frames end at a blank line. A last frame without a
// blank line is processed too, because hosts pass whole frames per chunk.
func (s *StreamRestorer) sse(mapping *Mapping, chunk []byte) []byte {
	var out []byte
	for len(chunk) > 0 {
		end := frameEnd(chunk)
		frame := chunk[:end]
		chunk = chunk[end:]
		out = append(out, s.frame(mapping, frame)...)
	}
	return out
}

func frameEnd(chunk []byte) int {
	for _, separator := range []string{"\n\n", "\r\n\r\n"} {
		if index := bytes.Index(chunk, []byte(separator)); index >= 0 {
			return index + len(separator)
		}
	}
	return len(chunk)
}

func (s *StreamRestorer) frame(mapping *Mapping, frame []byte) []byte {
	lines := bytes.SplitAfter(frame, []byte("\n"))
	dataLine := -1
	for i, line := range lines {
		if bytes.HasPrefix(line, []byte("data:")) {
			if dataLine >= 0 {
				return frame // several data lines: rare, left as they are
			}
			dataLine = i
		}
	}
	if dataLine < 0 {
		return frame
	}
	line := lines[dataLine]
	content := bytes.TrimPrefix(line, []byte("data:"))
	payload := bytes.TrimSpace(content)
	var header []byte
	for i, other := range lines {
		if i != dataLine && len(bytes.TrimSpace(other)) > 0 {
			header = append(header, other...)
		}
	}
	isJSON := len(payload) > 0 && (payload[0] == '{' || payload[0] == '[') && json.Valid(payload)
	if !isJSON {
		// An event without text, such as [DONE]: deliver held text before it.
		return append(s.flushAll(), frame...)
	}
	processed, prefix, ok := s.event(mapping, payload, true)
	if !ok {
		return frame
	}
	s.setTemplateHeaders(header)
	start := bytes.Index(line, payload)
	newLine := append(append(append([]byte(nil), line[:start]...), processed...), line[start+len(payload):]...)
	var rebuilt []byte
	rebuilt = append(rebuilt, prefix...)
	for i, other := range lines {
		if i == dataLine {
			rebuilt = append(rebuilt, newLine...)
		} else {
			rebuilt = append(rebuilt, other...)
		}
	}
	return rebuilt
}

// setTemplateHeaders fills in the frame header of templates made by the event
// that was just processed.
func (s *StreamRestorer) setTemplateHeaders(header []byte) {
	for key, entry := range s.templates {
		if entry.header == nil {
			entry.header = append([]byte{}, header...)
			s.templates[key] = entry
		}
	}
}

// flushAll returns SSE frames for all held text.
func (s *StreamRestorer) flushAll() []byte {
	var out []byte
	for key := range s.carry {
		out = append(out, s.synthesize(key)...)
	}
	return out
}

// synthesize returns one SSE frame with the held text of key, made from the
// field's last frame, and forgets the held text.
func (s *StreamRestorer) synthesize(key string) []byte {
	entry := s.carry[key]
	delete(s.carry, key)
	t, ok := s.templates[key]
	delete(s.templates, key)
	if !ok {
		s.stats.Dropped++
		return nil
	}
	document, err := parseDocumentWith(t.json, parseOptions{paths: true})
	if err != nil {
		s.stats.Dropped++
		return nil
	}
	rebuilt, _, err := document.rewriteLeaves(func(item leaf) (string, bool) {
		if item.path == t.path {
			return entry.text, true
		}
		if isDeltaPath(item.path) {
			return "", true
		}
		return "", false
	}, nil)
	if err != nil {
		s.stats.Dropped++
		return nil
	}
	out := append([]byte(nil), t.header...)
	out = append(out, "data: "...)
	out = append(out, rebuilt...)
	return append(out, "\n\n"...)
}

// event restores one JSON event. With frames, held text of fields that do not
// continue in this event comes back as frames to send before it. Without, held
// text is added to this event where the field's parent object exists.
func (s *StreamRestorer) event(mapping *Mapping, raw []byte, frames bool) ([]byte, []byte, bool) {
	document, err := parseDocumentWith(raw, parseOptions{paths: true})
	if err != nil {
		s.stats.Passthrough++
		return nil, nil, false
	}
	top := topLevel(raw)
	discriminator := top.discriminator()
	terminal := top.terminal() || hasFinishReason(raw)
	fragmentEvent := strings.HasSuffix(top.eventType, "arguments.delta")

	present := map[string]bool{}
	for _, item := range document.leaves {
		if !item.opaque && isDeltaPath(item.path) {
			present[discriminator+"\x00"+item.path] = true
		}
	}

	var prefix []byte
	var inserts []edit
	for key, entry := range s.carry {
		if present[key] {
			continue
		}
		if frames {
			prefix = append(prefix, s.synthesize(key)...)
			continue
		}
		parentPath, member := splitPath(entry.path)
		if parent, ok := document.objects[parentPath]; ok && !hasLeaf(document, entry.path) {
			encoded, err := encodeString(entry.text)
			if err == nil {
				text := append(append([]byte(`"`+member+`":`), encoded...), func() []byte {
					if parent.empty {
						return nil
					}
					return []byte(",")
				}()...)
				inserts = append(inserts, edit{start: parent.open + 1, end: parent.open + 1, text: text})
				delete(s.carry, key)
				delete(s.templates, key)
				continue
			}
		}
		if terminal {
			delete(s.carry, key)
			delete(s.templates, key)
			s.stats.Dropped++
		}
	}

	rebuilt, _, err := document.rewriteLeaves(func(item leaf) (string, bool) {
		escape := isFragmentPath(item.path) || (fragmentEvent && item.path == "delta")
		if !isDeltaPath(item.path) {
			restored, done, missing := mapping.restore(item.value, escape)
			s.stats.Restored += done
			s.stats.Unknown += missing
			return restored, done > 0
		}
		key := discriminator + "\x00" + item.path
		text := s.carry[key].text + item.value
		delete(s.carry, key)
		hold := 0
		if !terminal {
			hold = holdback(text)
		}
		emit, done, missing := mapping.restore(text[:len(text)-hold], escape)
		s.stats.Restored += done
		s.stats.Unknown += missing
		if hold > 0 {
			s.stats.Held++
			s.carry[key] = carried{path: item.path, text: text[len(text)-hold:]}
			if frames {
				// The header comes from the frame; frame() fills it in.
				s.templates[key] = template{json: append([]byte(nil), raw...), path: item.path}
			}
		}
		return emit, emit != item.value
	}, inserts)
	if err != nil {
		s.stats.Passthrough++
		return nil, nil, false
	}
	return rebuilt, prefix, true
}

// isDeltaPath reports whether a field holds a piece of a longer text: OpenAI and
// Anthropic delta objects, Responses API delta events and Gemini candidate parts.
// Other fields hold whole values and are restored without holding text back.
func isDeltaPath(path string) bool {
	if path == "delta" || strings.HasPrefix(path, "delta.") || strings.Contains(path, ".delta.") {
		return true
	}
	return strings.HasPrefix(path, "candidates.") && strings.Contains(path, ".parts.") && strings.HasSuffix(path, ".text")
}

// isFragmentPath reports whether a field holds a piece of JSON source, such as
// streamed tool call arguments.
func isFragmentPath(path string) bool {
	return strings.HasSuffix(path, ".partial_json") || strings.HasSuffix(path, ".arguments") || path == "partial_json" || path == "arguments"
}

func splitPath(path string) (string, string) {
	index := strings.LastIndexByte(path, '.')
	if index < 0 {
		return "", path
	}
	return path[:index], path[index+1:]
}

func hasLeaf(document *document, path string) bool {
	for _, item := range document.leaves {
		if item.path == path {
			return true
		}
	}
	return false
}

// holdback returns the length of the end of text that could be the start of a
// placeholder.
func holdback(text string) int {
	start := max(0, len(text)-(PlaceholderMaxLen-1))
	for i := start; i < len(text); i++ {
		if text[i] == '[' && isPlaceholderStart(text[i:]) {
			return len(text) - i
		}
	}
	return 0
}

// isPlaceholderStart reports whether text is the start of a placeholder but not
// a whole one.
func isPlaceholderStart(text string) bool {
	if len(text) <= len(placeholderPrefix) {
		return strings.HasPrefix(placeholderPrefix, text)
	}
	if !strings.HasPrefix(text, placeholderPrefix) {
		return false
	}
	rest := text[len(placeholderPrefix):]
	n := 0
	for n < len(rest) && isIDChar(rest[n]) {
		n++
	}
	if n > longIDLen {
		return false
	}
	switch rest[n:] {
	case "":
		return true
	case "]":
		return n == shortIDLen || n == longIDLen
	}
	return false
}

func isIDChar(c byte) bool {
	return (c >= 'A' && c <= 'Z') || (c >= '2' && c <= '7')
}

type topFields struct {
	eventType    string
	index        string
	outputIndex  string
	contentIndex string
	itemID       string
}

func topLevel(raw []byte) topFields {
	var fields struct {
		Type         json.RawMessage `json:"type"`
		Index        json.RawMessage `json:"index"`
		OutputIndex  json.RawMessage `json:"output_index"`
		ContentIndex json.RawMessage `json:"content_index"`
		ItemID       json.RawMessage `json:"item_id"`
	}
	_ = json.Unmarshal(raw, &fields)
	var eventType string
	_ = json.Unmarshal(fields.Type, &eventType)
	return topFields{
		eventType:    eventType,
		index:        string(fields.Index),
		outputIndex:  string(fields.OutputIndex),
		contentIndex: string(fields.ContentIndex),
		itemID:       string(fields.ItemID),
	}
}

// discriminator separates fields with the same path that belong to different
// content blocks or output items.
func (t topFields) discriminator() string {
	return t.index + "/" + t.outputIndex + "/" + t.contentIndex + "/" + t.itemID
}

func (t topFields) terminal() bool {
	switch t.eventType {
	case "message_stop", "message_delta", "response.completed", "response.incomplete", "response.failed", "response.done", "error":
		return true
	}
	return false
}

func hasFinishReason(raw []byte) bool {
	for _, marker := range []string{`"finish_reason":"`, `"finishReason":"`, `"stop_reason":"`} {
		if bytes.Contains(raw, []byte(marker)) {
			return true
		}
	}
	return false
}
