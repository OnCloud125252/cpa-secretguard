package redact

import (
	"encoding/json"
	"math/rand/v2"
	"sort"
	"strings"
	"testing"

	"secretguard/internal/fake"
)

// pieces of string literal source and what they decode to.
var literalPieces = []struct{ raw, decoded string }{
	{`a`, "a"}, {`Z`, "Z"}, {` `, " "}, {`\n`, "\n"}, {`\t`, "\t"}, {`\"`, `"`}, {`\\`, `\`}, {`\/`, "/"},
	{`\u003c`, "<"}, {`\u00e9`, "é"}, {`é`, "é"}, {`中`, "中"}, {`\u4e2d`, "中"}, {`\ud83d\ude00`, "😀"}, {`😀`, "😀"},
}

func TestRawPositions(t *testing.T) {
	random := rand.New(rand.NewPCG(1, 2))
	for range 2000 {
		var raw, decoded strings.Builder
		var boundaries []int // decoded offsets at piece boundaries
		raw.WriteByte('"')
		for range random.IntN(30) {
			piece := literalPieces[random.IntN(len(literalPieces))]
			boundaries = append(boundaries, decoded.Len())
			raw.WriteString(piece.raw)
			decoded.WriteString(piece.decoded)
		}
		boundaries = append(boundaries, decoded.Len())
		raw.WriteByte('"')
		literal := []byte(raw.String())
		var want string
		if err := json.Unmarshal(literal, &want); err != nil || want != decoded.String() {
			t.Fatalf("bad test literal %s", literal)
		}
		positions := []int{boundaries[random.IntN(len(boundaries))], boundaries[random.IntN(len(boundaries))]}
		sort.Ints(positions)
		out, ok := rawPositions(literal, want, positions)
		if !ok {
			t.Fatalf("%s: positions %v not mapped", literal, positions)
		}
		var between string
		if err := json.Unmarshal(append(append([]byte(`"`), literal[out[0]:out[1]]...), '"'), &between); err != nil || between != want[positions[0]:positions[1]] {
			t.Fatalf("%s: %v -> %v gives %q, want %q", literal, positions, out, between, want[positions[0]:positions[1]])
		}
	}
	if _, ok := rawPositions([]byte(`"a\u00e9b"`), "aéb", []int{2}); ok {
		t.Fatal("a position inside one escape must not map")
	}
	if _, ok := rawPositions([]byte("\"a\xffb\""), "a\ufffdb", []int{0, 1}); ok {
		t.Fatal("invalid UTF-8 must not map")
	}
}

// TestEditsMatchWholeRewrite checks that the small edits give the same JSON
// value as rewriting whole strings, that they never overlap, and that the result
// is valid JSON. CLIProxyAPI keeps the original body when edits overlap or give
// invalid JSON, so either would let secrets through.
func TestEditsMatchWholeRewrite(t *testing.T) {
	redactor := newTestRedactor(t)
	random := rand.New(rand.NewPCG(3, 4))
	for round := range 300 {
		secrets := []string{fake.GitHubToken(uint64(round)), fake.AWSKeyID(uint64(round) + 1000)}
		var builder strings.Builder
		for range 1 + random.IntN(40) {
			switch random.IntN(5) {
			case 0:
				// Rules need word boundaries around a key.
				builder.WriteString(" " + secrets[random.IntN(len(secrets))] + " ")
			case 1:
				builder.WriteString("\n\t\"quoted\" \\ é 中 😀 <tag> ")
			default:
				builder.WriteString(fake.Random(uint64(random.Int()), 1+random.IntN(12)) + " ")
			}
		}
		text := builder.String() + " " + secrets[0]
		body := mustJSON(t, map[string]any{"messages": []any{
			map[string]any{"role": "user", "content": text},
			map[string]any{"role": "assistant", "content": []any{map[string]any{"type": "text", "text": "again " + text}}},
		}})
		if random.IntN(2) == 0 {
			// Escape every non-ASCII character, as some clients do.
			body = []byte(strings.NewReplacer("é", `\u00e9`, "中", `\u4e2d`, "😀", `\ud83d\ude00`).Replace(string(body)))
		}
		result, err := redactor.RedactRequest("caller", body)
		if err != nil {
			t.Fatal(err)
		}
		sorted := append([]Edit(nil), result.Edits...)
		sort.Slice(sorted, func(i, j int) bool { return sorted[i].Start < sorted[j].Start })
		for i := 1; i < len(sorted); i++ {
			if sorted[i].Start < sorted[i-1].End {
				t.Fatal("edits overlap")
			}
		}
		redacted := result.Apply(body)
		if !json.Valid(redacted) {
			t.Fatalf("invalid JSON:\n%s", redacted)
		}
		document, err := parseDocument(body)
		if err != nil {
			t.Fatal(err)
		}
		values := map[string]string{}
		for placeholder, value := range result.Mapping.tokens {
			if _, ok := values[value]; !ok || len(placeholder) < len(values[value]) {
				values[value] = placeholder
			}
		}
		whole, _, err := document.rewrite(func(value string) (string, bool) {
			out, count := newMatcher(values).replace(value)
			return out, count > 0
		})
		if err != nil {
			t.Fatal(err)
		}
		var got, want any
		if json.Unmarshal(redacted, &got) != nil || json.Unmarshal(whole, &want) != nil {
			t.Fatal("decode")
		}
		gotJSON, _ := json.Marshal(got)
		wantJSON, _ := json.Marshal(want)
		if string(gotJSON) != string(wantJSON) {
			t.Fatalf("round %d:\n got %s\nwant %s", round, gotJSON, wantJSON)
		}
		for _, secret := range secrets {
			if strings.Contains(string(redacted), secret) {
				t.Fatalf("round %d: secret left", round)
			}
		}
	}
}

func TestLargeStringGivesSmallEdit(t *testing.T) {
	redactor := newTestRedactor(t)
	secret := fake.GitHubToken(80)
	body := mustJSON(t, map[string]any{"messages": []any{map[string]any{"role": "user",
		"content": strings.Repeat("line of output\n", 200_000) + secret}}})
	result, err := redactor.RedactRequest("caller", body)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Edits) != 1 || len(result.Edits[0].Text) > PlaceholderMaxLen {
		t.Fatalf("edits = %d, first %d bytes", len(result.Edits), len(result.Edits[0].Text))
	}
}

func TestImagesAreNotDecoded(t *testing.T) {
	body := mustJSON(t, map[string]any{"messages": []any{map[string]any{"role": "user", "content": []any{
		map[string]any{"type": "image", "source": map[string]any{"type": "base64", "data": strings.Repeat("QUJD", 1000)}},
		map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:image/png;base64," + strings.Repeat("QUJD", 1000)}},
	}}}})
	document, err := parseDocument(body)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range document.leaves {
		if item.end-item.start > 1000 && (item.value != "" || !item.binary) {
			t.Fatalf("large data leaf decoded or not binary: %+v", item.path)
		}
	}
}
