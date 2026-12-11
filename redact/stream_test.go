package redact

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"secretguard/internal/fake"
)

// streamCase is a model answer with placeholders and the text the client must see.
type streamCase struct {
	mapping  *Mapping
	model    string // what the model writes
	want     string // what the client must see
	argument string // tool call arguments the model writes, JSON source
	wantArgs map[string]string
}

func newStreamCase(t *testing.T) streamCase {
	t.Helper()
	redactor := newTestRedactor(t)
	token := fake.GitHubToken(40)
	key := strings.Join(fake.PrivateKeyLines(41, 2), "\n")
	result, err := redactor.RedactRequest("caller", mustJSON(t, map[string]any{"messages": []any{
		map[string]any{"role": "user", "content": "token " + token + "\n" + key},
	}}))
	if err != nil {
		t.Fatal(err)
	}
	tokenPlaceholder := shortPlaceholder("caller", token)
	keyPlaceholder := shortPlaceholder("caller", key)
	return streamCase{
		mapping:  result.Mapping,
		model:    "Use " + tokenPlaceholder + " twice: " + tokenPlaceholder + ". Unknown [[SECRET_AAAAAAAA]], a [link] and [[not one]]. Ends with [",
		want:     "Use " + token + " twice: " + token + ". Unknown [[SECRET_AAAAAAAA]], a [link] and [[not one]]. Ends with [",
		argument: `{"path":"id_rsa","content":"` + keyPlaceholder + `","note":"[x]"}`,
		wantArgs: map[string]string{"path": "id_rsa", "content": key, "note": "[x]"},
	}
}

func split(text string, size int) []string {
	var pieces []string
	for len(text) > size {
		pieces = append(pieces, text[:size])
		text = text[size:]
	}
	return append(pieces, text)
}

func sseFrame(event string, payload any) []byte {
	raw, _ := json.Marshal(payload)
	return []byte("event: " + event + "\ndata: " + string(raw) + "\n\n")
}

// sseEvents returns the JSON payloads of SSE frames in order.
func sseEvents(t *testing.T, stream []byte) []map[string]any {
	t.Helper()
	var events []map[string]any
	for _, line := range bytes.Split(stream, []byte("\n")) {
		payload, ok := bytes.CutPrefix(line, []byte("data: "))
		if !ok || !json.Valid(payload) {
			continue
		}
		var event map[string]any
		if err := json.Unmarshal(payload, &event); err != nil {
			t.Fatal(err)
		}
		events = append(events, event)
	}
	return events
}

func run(t *testing.T, chunks [][]byte, mapping *Mapping) ([]byte, StreamStats) {
	t.Helper()
	restorer := NewStreamRestorer()
	var out []byte
	for _, chunk := range chunks {
		next, _ := restorer.Chunk(mapping, chunk)
		out = append(out, next...)
		if json.Valid(bytes.TrimSpace(next)) {
			out = append(out, '\n')
		}
	}
	return out, restorer.Stats()
}

func checkArguments(t *testing.T, arguments string, want map[string]string) {
	t.Helper()
	var got map[string]string
	if err := json.Unmarshal([]byte(arguments), &got); err != nil {
		t.Fatalf("arguments are not valid JSON: %v\n%s", err, arguments)
	}
	for key, value := range want {
		if got[key] != value {
			t.Fatalf("argument %s = %q", key, got[key])
		}
	}
}

func TestStreamClaude(t *testing.T) {
	c := newStreamCase(t)
	for size := 1; size <= 12; size++ {
		chunks := [][]byte{
			sseFrame("message_start", map[string]any{"type": "message_start", "message": map[string]any{"id": "m", "content": []any{}}}),
			sseFrame("content_block_start", map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "text", "text": ""}}),
		}
		for _, piece := range split(c.model, size) {
			chunks = append(chunks, sseFrame("content_block_delta", map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": piece}}))
		}
		chunks = append(chunks, sseFrame("content_block_stop", map[string]any{"type": "content_block_stop", "index": 0}))
		chunks = append(chunks, sseFrame("content_block_start", map[string]any{"type": "content_block_start", "index": 1, "content_block": map[string]any{"type": "tool_use", "id": "t", "name": "write", "input": map[string]any{}}}))
		for _, piece := range split(c.argument, size) {
			chunks = append(chunks, sseFrame("content_block_delta", map[string]any{"type": "content_block_delta", "index": 1, "delta": map[string]any{"type": "input_json_delta", "partial_json": piece}}))
		}
		chunks = append(chunks,
			sseFrame("content_block_stop", map[string]any{"type": "content_block_stop", "index": 1}),
			sseFrame("message_delta", map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": "tool_use"}}),
			sseFrame("message_stop", map[string]any{"type": "message_stop"}))
		out, stats := run(t, chunks, c.mapping)
		var text, arguments strings.Builder
		var order []string
		for _, event := range sseEvents(t, out) {
			order = append(order, event["type"].(string))
			delta, _ := event["delta"].(map[string]any)
			if event["type"] != "content_block_delta" {
				continue
			}
			if event["index"].(float64) == 0 {
				text.WriteString(delta["text"].(string))
			} else {
				arguments.WriteString(delta["partial_json"].(string))
			}
		}
		if text.String() != c.want {
			t.Fatalf("size %d: text\n got %q\nwant %q", size, text.String(), c.want)
		}
		checkArguments(t, arguments.String(), c.wantArgs)
		if stats.Dropped != 0 || stats.Restored != 3 {
			t.Fatalf("size %d: stats %+v", size, stats)
		}
		if order[len(order)-1] != "message_stop" {
			t.Fatalf("size %d: event order %v", size, order)
		}
	}
}

func TestStreamOpenAIChat(t *testing.T) {
	c := newStreamCase(t)
	for size := 1; size <= 12; size++ {
		var chunks [][]byte
		for _, piece := range split(c.model, size) {
			chunks = append(chunks, mustJSON(t, map[string]any{"id": "c", "choices": []any{map[string]any{"index": 0, "delta": map[string]any{"content": piece}}}}))
		}
		for _, piece := range split(c.argument, size) {
			chunks = append(chunks, mustJSON(t, map[string]any{"id": "c", "choices": []any{map[string]any{"index": 0, "delta": map[string]any{
				"tool_calls": []any{map[string]any{"index": 0, "function": map[string]any{"arguments": piece}}},
			}}}}))
		}
		chunks = append(chunks, []byte(`{"id":"c","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}`))
		out, stats := run(t, chunks, c.mapping)
		var text, arguments strings.Builder
		for _, line := range bytes.Split(bytes.TrimSpace(out), []byte("\n")) {
			var event struct {
				Choices []struct {
					Delta struct {
						Content   string `json:"content"`
						ToolCalls []struct {
							Function struct {
								Arguments string `json:"arguments"`
							} `json:"function"`
						} `json:"tool_calls"`
					} `json:"delta"`
				} `json:"choices"`
			}
			if err := json.Unmarshal(line, &event); err != nil {
				t.Fatalf("size %d: %v: %s", size, err, line)
			}
			text.WriteString(event.Choices[0].Delta.Content)
			for _, call := range event.Choices[0].Delta.ToolCalls {
				arguments.WriteString(call.Function.Arguments)
			}
		}
		if text.String() != c.want {
			t.Fatalf("size %d: text\n got %q\nwant %q", size, text.String(), c.want)
		}
		checkArguments(t, arguments.String(), c.wantArgs)
		if stats.Dropped != 0 {
			t.Fatalf("size %d: stats %+v", size, stats)
		}
	}
}

func TestStreamResponses(t *testing.T) {
	c := newStreamCase(t)
	for size := 1; size <= 12; size++ {
		var chunks [][]byte
		for _, piece := range split(c.model, size) {
			chunks = append(chunks, sseFrame("response.output_text.delta", map[string]any{"type": "response.output_text.delta", "item_id": "msg", "output_index": 0, "content_index": 0, "delta": piece}))
		}
		chunks = append(chunks, sseFrame("response.output_text.done", map[string]any{"type": "response.output_text.done", "item_id": "msg", "output_index": 0, "content_index": 0, "text": c.model}))
		for _, piece := range split("summary of "+c.model[:30], size) {
			chunks = append(chunks, sseFrame("response.reasoning_summary_text.delta", map[string]any{"type": "response.reasoning_summary_text.delta", "item_id": "rs", "output_index": 1, "delta": piece}))
		}
		for _, piece := range split(c.argument, size) {
			chunks = append(chunks, sseFrame("response.function_call_arguments.delta", map[string]any{"type": "response.function_call_arguments.delta", "item_id": "fc", "output_index": 2, "delta": piece}))
		}
		chunks = append(chunks, sseFrame("response.completed", map[string]any{"type": "response.completed", "response": map[string]any{"status": "completed"}}))
		out, stats := run(t, chunks, c.mapping)
		var text, summary, arguments strings.Builder
		var done string
		for _, event := range sseEvents(t, out) {
			switch event["type"] {
			case "response.output_text.delta":
				text.WriteString(event["delta"].(string))
			case "response.output_text.done":
				done = event["text"].(string)
			case "response.reasoning_summary_text.delta":
				summary.WriteString(event["delta"].(string))
			case "response.function_call_arguments.delta":
				arguments.WriteString(event["delta"].(string))
			}
		}
		if text.String() != c.want || done != c.want {
			t.Fatalf("size %d: text\n got %q\ndone %q\nwant %q", size, text.String(), done, c.want)
		}
		if summary.String() != "summary of "+c.model[:30] {
			t.Fatalf("size %d: reasoning summary must keep placeholders: %q", size, summary.String())
		}
		checkArguments(t, arguments.String(), c.wantArgs)
		if stats.Dropped != 0 {
			t.Fatalf("size %d: stats %+v", size, stats)
		}
	}
}

func TestStreamGemini(t *testing.T) {
	c := newStreamCase(t)
	// The last chunk holds text and the finish reason, as Gemini sends it.
	text := strings.TrimSuffix(c.model, "[")
	want := strings.TrimSuffix(c.want, "[")
	for size := 1; size <= 12; size++ {
		pieces := split(text, size)
		var chunks [][]byte
		for i, piece := range pieces {
			candidate := map[string]any{"content": map[string]any{"role": "model", "parts": []any{
				map[string]any{"text": "thought " + piece, "thought": true},
				map[string]any{"text": piece},
			}}}
			if i == len(pieces)-1 {
				candidate["finishReason"] = "STOP"
			}
			chunks = append(chunks, mustJSON(t, map[string]any{"candidates": []any{candidate}}))
		}
		out, stats := run(t, chunks, c.mapping)
		var got, thoughts strings.Builder
		for _, line := range bytes.Split(bytes.TrimSpace(out), []byte("\n")) {
			var event struct {
				Candidates []struct {
					Content struct {
						Parts []struct {
							Text    string `json:"text"`
							Thought bool   `json:"thought"`
						} `json:"parts"`
					} `json:"content"`
				} `json:"candidates"`
			}
			if err := json.Unmarshal(line, &event); err != nil {
				t.Fatal(err)
			}
			for _, part := range event.Candidates[0].Content.Parts {
				if part.Thought {
					thoughts.WriteString(strings.TrimPrefix(part.Text, "thought "))
				} else {
					got.WriteString(part.Text)
				}
			}
		}
		if got.String() != want {
			t.Fatalf("size %d:\n got %q\nwant %q", size, got.String(), want)
		}
		if thoughts.String() != text {
			t.Fatalf("size %d: thoughts must keep placeholders", size)
		}
		if stats.Dropped != 0 {
			t.Fatalf("size %d: stats %+v", size, stats)
		}
	}
}

func TestStreamPassThrough(t *testing.T) {
	c := newStreamCase(t)
	restorer := NewStreamRestorer()
	for _, chunk := range [][]byte{[]byte("plain text"), []byte(": keep-alive\n\n"), []byte("data: [DONE]\n\n"), {}} {
		out, changed := restorer.Chunk(c.mapping, chunk)
		if changed || !bytes.Equal(out, chunk) {
			t.Fatalf("chunk %q changed to %q", chunk, out)
		}
	}
}

func TestIsPlaceholderStart(t *testing.T) {
	short, long := placeholderIDs(testKey, "caller", "value")
	for i := 1; i < len(short); i++ {
		if !isPlaceholderStart(short[:i]) {
			t.Fatalf("%q is a start", short[:i])
		}
	}
	for i := len(short) - 2; i < len(long); i++ {
		if !isPlaceholderStart(long[:i]) {
			t.Fatalf("%q is a start", long[:i])
		}
	}
	for _, text := range []string{short, long, "[x", "[[SECRET_ABCDEFGHI]", "[[SECRET_abc", "[[SECRET_" + strings.Repeat("A", 25)} {
		if isPlaceholderStart(text) {
			t.Fatalf("%q is not a start", text)
		}
	}
	if got := holdback("text [[SEC"); got != 5 {
		t.Fatalf("holdback = %d", got)
	}
	if got := holdback(fmt.Sprintf("a %s b", short)); got != 0 {
		t.Fatalf("holdback of complete placeholder = %d", got)
	}
}
