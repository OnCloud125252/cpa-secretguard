package redact

import (
	"bytes"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"testing"

	"secretguard/detect"
	"secretguard/internal/fake"
)

var testKey = []byte("0123456789abcdef0123456789abcdef")

func newTestRedactor(t *testing.T) *Redactor {
	t.Helper()
	engine, err := NewEngine(detect.Options{})
	if err != nil {
		t.Fatal(err)
	}
	detector := engine.Replace
	redactor, err := New(Config{Key: testKey, Detector: detector})
	if err != nil {
		t.Fatal(err)
	}
	return redactor
}

// testResult adds the redacted body to a result.
type testResult struct {
	RequestResult
	Body []byte
}

func redactTest(redactor *Redactor, scope string, body []byte) (testResult, error) {
	result, err := redactor.RedactRequest(scope, body)
	if err != nil {
		return testResult{}, err
	}
	redacted := result.Apply(body)
	if !json.Valid(redacted) {
		return testResult{}, errors.New("edits gave invalid JSON")
	}
	return testResult{RequestResult: result, Body: redacted}, nil
}

func shortPlaceholder(scope, value string) string {
	short, _ := placeholderIDs(testKey, scope, value)
	return short
}

func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func claudeRequest(t *testing.T, secret string) []byte {
	return mustJSON(t, map[string]any{
		"model": "claude",
		"messages": []any{
			map[string]any{"role": "user", "content": "my token is " + secret},
			map[string]any{"role": "assistant", "content": []any{
				map[string]any{"type": "thinking", "thinking": "the user token " + secret, "signature": "sig"},
				map[string]any{"type": "tool_use", "id": "t1", "name": "Bash", "input": map[string]any{"command": "gh auth login --with-token " + secret}},
			}},
			map[string]any{"role": "user", "content": []any{
				map[string]any{"type": "tool_result", "tool_use_id": "t1", "content": "logged in with " + secret},
			}},
		},
	})
}

func TestRedactClaudeRequest(t *testing.T) {
	redactor := newTestRedactor(t)
	secret := fake.GitHubToken(10)
	result, err := redactTest(redactor, "caller", claudeRequest(t, secret))
	if err != nil {
		t.Fatal(err)
	}
	body := string(result.Body)
	if strings.Count(body, secret) != 1 || !strings.Contains(body, `"thinking":"the user token `+secret) {
		t.Fatalf("secret must stay only in the signed thinking text:\n%s", body)
	}
	if result.Replaced != 3 || result.Mapping.Len() != 1 || result.OpaqueExposures != 1 {
		t.Fatalf("result = %+v", result)
	}
	placeholder := shortPlaceholder("caller", secret)
	if strings.Count(body, placeholder) != 3 {
		t.Fatalf("want 3 placeholders %s:\n%s", placeholder, body)
	}
}

// A tool call that writes a JSON file holds the file as an escaped string in
// its arguments, the only place of the secret in the request. The secret is an
// old Google client secret without the GOCSPX- prefix, which only the key
// name points to.
func TestRedactJSONFileInToolCall(t *testing.T) {
	redactor := newTestRedactor(t)
	secret := fake.Random(12, 24)
	file := mustJSON(t, map[string]any{"installed": map[string]any{"client_id": "app", "client_secret": secret}})
	arguments := mustJSON(t, map[string]any{"path": "client_secret.json", "content": string(file)})
	body := mustJSON(t, map[string]any{"messages": []any{map[string]any{
		"role":       "assistant",
		"tool_calls": []any{map[string]any{"id": "call", "type": "function", "function": map[string]any{"name": "write", "arguments": string(arguments)}}},
	}}})
	result, err := redactTest(redactor, "caller", body)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(result.Body, []byte(secret)) || result.Replaced != 1 {
		t.Fatalf("the secret in the escaped file must be replaced: %+v\n%s", result.RequestResult, result.Body)
	}
}

func TestPlaceholdersAreStable(t *testing.T) {
	secret := fake.GitHubToken(11)
	body := claudeRequest(t, secret)
	first, err := redactTest(newTestRedactor(t), "caller", body)
	if err != nil {
		t.Fatal(err)
	}
	restarted, err := redactTest(newTestRedactor(t), "caller", body)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first.Body, restarted.Body) {
		t.Fatal("a restart must give the same bytes")
	}
	other, err := redactTest(newTestRedactor(t), "other caller", body)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(first.Body, other.Body) {
		t.Fatal("another scope must give other placeholders")
	}
	again, err := redactTest(newTestRedactor(t), "caller", first.Body)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first.Body, again.Body) {
		t.Fatalf("redacting twice must change nothing:\n%s\n%s", first.Body, again.Body)
	}
}

func TestNothingCarriesOverBetweenRequests(t *testing.T) {
	redactor := newTestRedactor(t)
	secret := fake.GitHubToken(12)
	first, err := redactTest(redactor, "caller", claudeRequest(t, secret))
	if err != nil {
		t.Fatal(err)
	}
	placeholder := shortPlaceholder("caller", secret)
	// The bare value matches no rule. Only the request that held the full token
	// may replace it.
	bare := strings.TrimPrefix(secret, "ghp_")
	later, err := redactTest(redactor, "caller", mustJSON(t, map[string]any{"messages": []any{map[string]any{"role": "user", "content": "bare " + bare}}}))
	if err != nil {
		t.Fatal(err)
	}
	if later.Replaced != 0 || later.Mapping.Len() != 0 {
		t.Fatalf("a later request must not use values of an earlier one: %s", later.Body)
	}
	if text, restored, unknown := later.Mapping.RestoreText(placeholder); restored != 0 || unknown != 1 || text != placeholder {
		t.Fatal("a later mapping must not restore placeholders of an earlier request")
	}
	if text, restored, _ := first.Mapping.RestoreText(placeholder); restored != 1 || text != secret {
		t.Fatal("the request's own mapping must restore its placeholder")
	}
}

func TestUnchangedBytesStay(t *testing.T) {
	redactor := newTestRedactor(t)
	secret := fake.GitHubToken(13)
	body := []byte(`{"a" : "x \u003c y",  "b":[1, 2.5e3, true, null], "c":"token ` + secret + `"}`)
	result, err := redactTest(redactor, "caller", body)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"a" : "x \u003c y",  "b":[1, 2.5e3, true, null], "c":"token ` + shortPlaceholder("caller", secret) + `"}`
	if string(result.Body) != want {
		t.Fatalf("got  %s\nwant %s", result.Body, want)
	}
}

func TestRestoreResponse(t *testing.T) {
	redactor := newTestRedactor(t)
	token := fake.GitHubToken(14)
	key := strings.Join(fake.PrivateKeyLines(15, 3), "\n")
	request := mustJSON(t, map[string]any{"messages": []any{map[string]any{"role": "user", "content": "token " + token + "\nkey:\n" + key}}})
	redacted, err := redactTest(redactor, "caller", request)
	if err != nil {
		t.Fatal(err)
	}
	mapping := redacted.Mapping
	tokenPlaceholder := shortPlaceholder("caller", token)
	keyPlaceholder := shortPlaceholder("caller", key)
	arguments := string(mustJSON(t, map[string]any{"path": "id_rsa", "content": keyPlaceholder}))
	response := mustJSON(t, map[string]any{
		"choices": []any{map[string]any{"message": map[string]any{
			"content":           "use " + tokenPlaceholder + " and [[SECRET_AAAAAAAA]]",
			"reasoning_content": "thought about " + tokenPlaceholder,
			"tool_calls":        []any{map[string]any{"function": map[string]any{"name": "write", "arguments": arguments}}},
		}}},
	})
	result, err := mapping.RestoreJSON(response)
	if err != nil {
		t.Fatal(err)
	}
	if result.Restored != 2 || result.Unknown != 1 {
		t.Fatalf("result = %+v", result)
	}
	var decoded struct {
		Choices []struct {
			Message struct {
				Content          string `json:"content"`
				ReasoningContent string `json:"reasoning_content"`
				ToolCalls        []struct {
					Function struct {
						Arguments string `json:"arguments"`
					} `json:"function"`
				} `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(result.Body, &decoded); err != nil {
		t.Fatal(err)
	}
	message := decoded.Choices[0].Message
	if message.Content != "use "+token+" and [[SECRET_AAAAAAAA]]" {
		t.Fatalf("content = %q", message.Content)
	}
	if !strings.Contains(message.ReasoningContent, tokenPlaceholder) {
		t.Fatalf("reasoning must keep the placeholder: %q", message.ReasoningContent)
	}
	var inner map[string]string
	if err := json.Unmarshal([]byte(message.ToolCalls[0].Function.Arguments), &inner); err != nil {
		t.Fatalf("arguments must stay valid JSON: %v", err)
	}
	if inner["content"] != key {
		t.Fatal("private key not restored with its line breaks")
	}
	var missing *Mapping
	if text, restored, unknown := missing.RestoreText(tokenPlaceholder); restored != 0 || unknown != 1 || text != tokenPlaceholder {
		t.Fatal("a nil mapping must restore nothing")
	}
}

func TestGeminiThoughtsAreOpaque(t *testing.T) {
	redactor := newTestRedactor(t)
	secret := fake.GitHubToken(16)
	body := mustJSON(t, map[string]any{"contents": []any{map[string]any{"role": "model", "parts": []any{
		map[string]any{"text": "thinking about " + secret, "thought": true},
		map[string]any{"text": "answer " + secret},
	}}}})
	result, err := redactTest(redactor, "caller", body)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(result.Body), secret) != 1 || result.Replaced != 1 || result.OpaqueExposures != 1 {
		t.Fatalf("result = %+v\n%s", result, result.Body)
	}
}

func TestBlockingErrors(t *testing.T) {
	engine, err := NewEngine(detect.Options{})
	if err != nil {
		t.Fatal(err)
	}
	detector := engine.Replace
	redactor, err := New(Config{Key: testKey, Detector: detector, MaxBodyBytes: 128})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := redactTest(redactor, "caller", []byte(`{"a":`)); !errors.Is(err, ErrMalformedJSON) {
		t.Fatalf("malformed: %v", err)
	}
	if _, err := redactTest(redactor, "caller", bytes.Repeat([]byte(" "), 129)); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("too large: %v", err)
	}
	if redactor.config.MaxBodyBytes != 128 {
		t.Fatal("custom limit ignored")
	}
	if defaulted := newTestRedactor(t); defaulted.config.MaxBodyBytes != DefaultMaxBodyBytes {
		t.Fatalf("default limit = %d", defaulted.config.MaxBodyBytes)
	}
}

func TestFailureBodies(t *testing.T) {
	for _, format := range []string{"claude", "openai", "openai-response", "codex", "gemini", "antigravity"} {
		for _, cause := range []error{ErrMalformedJSON, ErrTooLarge, ErrInternal} {
			failure := NewFailure(format, cause)
			var decoded map[string]any
			if err := json.Unmarshal(failure.Body, &decoded); err != nil {
				t.Fatalf("%s: %v", format, err)
			}
			if failure.Status < 400 || !strings.Contains(string(failure.Body), "secretguard blocked this request") {
				t.Fatalf("%s %v: %d %s", format, cause, failure.Status, failure.Body)
			}
		}
	}
	if NewFailure("claude", ErrMalformedJSON).Status != 400 || NewFailure("openai", ErrInternal).Status != 500 {
		t.Fatal("unexpected status")
	}
}

func TestPlaceholderPattern(t *testing.T) {
	short, long := placeholderIDs(testKey, "caller", "value")
	if len(short) != 19 || len(long) != PlaceholderMaxLen || !strings.HasPrefix(long, short[:len(short)-2]) {
		t.Fatalf("short %q, long %q", short, long)
	}
	for _, text := range []string{short, long} {
		if PlaceholderPattern.FindString("x"+text+"y") != text {
			t.Fatalf("pattern misses %q", text)
		}
	}
	if PlaceholderPattern.MatchString("[[SECRET_ABCDEFGHIJ]]") {
		t.Fatal("pattern must accept only the two lengths")
	}
}

// collidingRedactor gives the first two values the same short ID.
func collidingRedactor(t *testing.T, first, second string) *Redactor {
	redactor := newTestRedactor(t)
	redactor.ids = func(scope, value string) (string, string) {
		short, long := placeholderIDs(testKey, scope, value)
		if value == first || value == second {
			short = wrapID("COLLIDE2")
		}
		return short, long
	}
	return redactor
}

func TestShortIDCollision(t *testing.T) {
	first, second, other := fake.GitHubToken(30), fake.GitHubToken(31), fake.GitHubToken(32)
	for _, order := range [][]string{{first, second, other}, {other, second, first}} {
		redactor := collidingRedactor(t, first, second)
		body := mustJSON(t, map[string]any{"messages": []any{map[string]any{"role": "user", "content": strings.Join(order, " ")}}})
		result, err := redactTest(redactor, "caller", body)
		if err != nil {
			t.Fatal(err)
		}
		_, firstLong := placeholderIDs(testKey, "caller", first)
		_, secondLong := placeholderIDs(testKey, "caller", second)
		text := string(result.Body)
		if !strings.Contains(text, firstLong) || !strings.Contains(text, secondLong) || !strings.Contains(text, shortPlaceholder("caller", other)) {
			t.Fatalf("colliding values must use long IDs, others short:\n%s", text)
		}
		if strings.Contains(text, wrapID("COLLIDE2")) {
			t.Fatal("the shared short ID must not be used")
		}
		if restored, _, unknown := result.Mapping.RestoreText(wrapID("COLLIDE2")); unknown != 1 || restored != wrapID("COLLIDE2") {
			t.Fatal("an ambiguous short ID must not restore")
		}
		if got, _, _ := result.Mapping.RestoreText(firstLong + secondLong); got != first+second {
			t.Fatal("long IDs must restore")
		}
	}
}

func TestLongIDCollisionBlocks(t *testing.T) {
	first, second := fake.GitHubToken(33), fake.GitHubToken(34)
	redactor := newTestRedactor(t)
	redactor.ids = func(scope, value string) (string, string) {
		if value == first || value == second {
			return wrapID("COLLIDE2"), wrapID(strings.Repeat("A", longIDLen))
		}
		return placeholderIDs(testKey, scope, value)
	}
	body := mustJSON(t, map[string]any{"messages": []any{map[string]any{"role": "user", "content": first + " " + second}}})
	if _, err := redactTest(redactor, "caller", body); !errors.Is(err, ErrInternal) {
		t.Fatalf("want ErrInternal, got %v", err)
	}
}

func TestPlaceholderInThinkingIsSameValue(t *testing.T) {
	redactor := newTestRedactor(t)
	secret := fake.GitHubToken(35)
	short := shortPlaceholder("caller", secret)
	_, long := placeholderIDs(testKey, "caller", secret)
	body := mustJSON(t, map[string]any{"messages": []any{
		map[string]any{"role": "assistant", "content": []any{
			map[string]any{"type": "thinking", "thinking": "I will use " + short, "signature": "sig"},
			map[string]any{"type": "text", "text": "ran it with " + secret},
		}},
	}})
	result, err := redactTest(redactor, "caller", body)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(result.Body), short) != 2 || strings.Contains(string(result.Body), long) {
		t.Fatalf("the raw value must use the short ID that thinking already holds:\n%s", result.Body)
	}
	if got, _, _ := result.Mapping.RestoreText(short + long); got != secret+secret {
		t.Fatal("both forms must restore")
	}
}

func TestSecretsNameEachValueAndItsExposure(t *testing.T) {
	redactor := newTestRedactor(t)
	exposed := fake.GitHubToken(30)
	plain := fake.AWSKeyID(31)
	body := mustJSON(t, map[string]any{
		"messages": []any{
			map[string]any{"role": "user", "content": "token " + exposed + " and key " + plain},
			map[string]any{"role": "assistant", "content": []any{
				map[string]any{"type": "thinking", "thinking": "the user token " + exposed, "signature": "sig"},
			}},
		},
	})
	result, err := redactTest(redactor, "caller", body)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Secrets) != 2 {
		t.Fatalf("secrets = %d, want 2", len(result.Secrets))
	}
	for _, secret := range result.Secrets {
		short, long := placeholderIDs(testKey, "caller", secret.Value)
		if secret.Placeholder != short || secret.ID != long {
			t.Fatalf("%s: placeholder %s id %s, want %s %s", secret.Rule, secret.Placeholder, secret.ID, short, long)
		}
		if ShortID(long) != ShortID(short) || "[[SECRET_"+ShortID(long)+"]]" != short {
			t.Fatalf("%s: short ID %s of %s and %s", secret.Rule, ShortID(long), long, short)
		}
		want := []string(nil)
		if secret.Value == exposed {
			want = []string{"thinking"}
		}
		if !slices.Equal(secret.ExposedIn, want) {
			t.Fatalf("%s: exposed in %v, want %v", secret.Rule, secret.ExposedIn, want)
		}
	}
}

func TestExposedInNamesTheOpaqueField(t *testing.T) {
	redactor := newTestRedactor(t)
	secret := fake.GitHubToken(32)
	body := mustJSON(t, map[string]any{
		"messages": []any{
			map[string]any{"role": "user", "content": "token " + secret},
			map[string]any{"role": "assistant", "reasoning_content": "the token " + secret, "content": "ok"},
			map[string]any{"role": "assistant", "content": []any{
				map[string]any{"type": "reasoning", "summary": []any{map[string]any{"type": "summary_text", "text": "uses " + secret}}},
			}},
			map[string]any{"role": "model", "parts": []any{map[string]any{"thought": true, "text": "the token " + secret}}},
		},
	})
	result, err := redactTest(redactor, "caller", body)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Secrets) != 1 {
		t.Fatalf("secrets = %d, want 1", len(result.Secrets))
	}
	if want := []string{"reasoning", "reasoning_content", "thought"}; !slices.Equal(result.Secrets[0].ExposedIn, want) {
		t.Fatalf("exposed in %v, want %v", result.Secrets[0].ExposedIn, want)
	}
}

func TestCacheBytesFollowAddsAndEvictions(t *testing.T) {
	engine, err := NewEngine(detect.Options{})
	if err != nil {
		t.Fatal(err)
	}
	detector := engine.Replace
	redactor, err := New(Config{Key: testKey, Detector: detector, CacheEntries: 2})
	if err != nil {
		t.Fatal(err)
	}
	redactor.findings("token " + fake.GitHubToken(40))
	redactor.findings("token " + fake.GitHubToken(40))
	if got, want := redactor.CacheStats().Bytes, uint64(cacheEntryBytes+cacheSpanBytes); got != want {
		t.Fatalf("one entry with one span: %d bytes, want %d", got, want)
	}
	redactor.findings("no secret in this text 1")
	redactor.findings("no secret in this text 2")
	if got, want := redactor.CacheStats().Bytes, uint64(2*cacheEntryBytes); got != want {
		t.Fatalf("after the eviction of the span: %d bytes, want %d", got, want)
	}
}

func newWatchRedactor(t *testing.T, options detect.Options) *Redactor {
	t.Helper()
	engine, err := NewEngine(options)
	if err != nil {
		t.Fatal(err)
	}
	redactor, err := New(Config{Key: testKey, Detector: engine.Replace, Watch: engine.Watch})
	if err != nil {
		t.Fatal(err)
	}
	return redactor
}

func TestWatchListsValuesThatAreNotReplaced(t *testing.T) {
	redactor := newWatchRedactor(t, detect.Options{Replace: detect.Section{Rulesets: []detect.Ruleset{{Name: detect.BundledGitleaks, Disabled: []string{"aws-access-token"}}}}})
	github, aws, password := fake.GitHubToken(50), fake.AWSKeyID(51), "CorrectHorseStaple"
	body := mustJSON(t, map[string]any{"messages": []any{
		map[string]any{"role": "user", "content": "GITHUB_TOKEN=" + github + "\nAWS_KEY_ID=" + aws + "\nDB_PASSWORD=" + password},
	}})
	result, err := redactTest(redactor, "caller", body)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(result.Body, []byte(aws)) || !bytes.Contains(result.Body, []byte(password)) || bytes.Contains(result.Body, []byte(github)) {
		t.Fatal("only the secret of a rule that is on is replaced")
	}
	byValue := map[string]Secret{}
	for _, secret := range result.Secrets {
		byValue[secret.Value] = secret
	}
	if got := byValue[github]; got.Reason != "" || got.Placeholder == "" || got.Context != "GITHUB_TOKEN" {
		t.Fatalf("github = %+v", got)
	}
	if got := byValue[aws]; got.Reason != detect.MissRuleOff || got.Rule != "gitleaks/aws-access-token" || got.Placeholder != "" || got.Context != "AWS_KEY_ID" {
		t.Fatalf("aws = %+v", got)
	}
	if got := byValue[password]; got.Reason != detect.MissWatch || got.Rule != detect.WatchAssignment || got.Context != "DB_PASSWORD" {
		t.Fatalf("password = %+v", got)
	}
	if _, long := placeholderIDs(testKey, "caller", password); byValue[password].ID != long {
		t.Fatal("a value that is not replaced gets the ID of its placeholder")
	}
	if len(byValue) != 3 {
		t.Fatalf("the replaced token must not also be a watch value: %+v", byValue)
	}
}

func TestWithoutWatchNoMisses(t *testing.T) {
	redactor := newTestRedactor(t)
	result, err := redactTest(redactor, "caller", mustJSON(t, map[string]any{"content": "DB_PASSWORD=CorrectHorseStaple"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Secrets) != 0 {
		t.Fatalf("secrets = %+v", result.Secrets)
	}
}

func TestKeyBefore(t *testing.T) {
	cases := map[string]string{
		`DB_PASSWORD=`:                 "DB_PASSWORD",
		`"api_key": "`:                 "api_key",
		`Authorization: Bearer `:       "Authorization",
		`postgres://app:`:              "",
		`plain text `:                  "",
		strings.Repeat("x", 40) + `: `: strings.Repeat("x", 32),
	}
	for before, want := range cases {
		if got := keyBefore(before+"VALUE", len(before)); got != want {
			t.Errorf("keyBefore(%q) = %q, want %q", before, got, want)
		}
	}
}

func TestAllowedValuesAreNotListed(t *testing.T) {
	token := fake.GitHubToken(52)
	redactor := newWatchRedactor(t, detect.Options{Allow: detect.Section{Extra: []detect.Rule{{ID: "test-token", Regex: regexp.QuoteMeta(token)}}}})
	result, err := redactTest(redactor, "caller", mustJSON(t, map[string]any{"content": "GITHUB_TOKEN=" + token}))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(result.Body, []byte(token)) || len(result.Secrets) != 0 {
		t.Fatalf("an allowed value is not replaced and not listed: %+v", result.Secrets)
	}
}
