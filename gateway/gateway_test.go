package gateway

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginabi"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"

	"secretguard/internal/fake"
)

func call[T any](t *testing.T, plugin *Plugin, method string, request any) T {
	t.Helper()
	body, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	raw, ok := plugin.Handle(method, body)
	if !ok {
		t.Fatalf("%s failed: %s", method, raw)
	}
	var reply struct {
		OK     bool
		Result T
	}
	if err := json.Unmarshal(raw, &reply); err != nil || !reply.OK {
		t.Fatalf("%s reply %s: %v", method, raw, err)
	}
	return reply.Result
}

func writeKey(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "key")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func register(t *testing.T, plugin *Plugin, config string) registration {
	// Registration starts the memory samples and the stop history.
	t.Cleanup(plugin.Shutdown)
	return call[registration](t, plugin, pluginabi.MethodPluginRegister, map[string]any{"config_yaml": []byte(config), "schema_version": pluginabi.SchemaVersion})
}

func intercept(t *testing.T, plugin *Plugin, method string, request pluginapi.RequestInterceptRequest) pluginapi.RequestInterceptResponse {
	return call[pluginapi.RequestInterceptResponse](t, plugin, method, request)
}

// The plugin store and the management center load the logo from the main
// branch, so a moved or renamed icon file breaks the logo of every install.
func TestLogoIsAFileOnMain(t *testing.T) {
	prefix := strings.Replace(Repository, "https://github.com/", "https://raw.githubusercontent.com/", 1) + "/main/"
	path, found := strings.CutPrefix(Logo, prefix)
	if !found {
		t.Fatalf("Logo = %q, want a URL that starts with %q", Logo, prefix)
	}
	if _, err := os.Stat(filepath.Join("..", filepath.FromSlash(path))); err != nil {
		t.Fatalf("Logo points to a missing file: %v", err)
	}
	if reply := register(t, NewPlugin(), ""); reply.Metadata.Logo != Logo {
		t.Fatalf("metadata logo = %q, want %q", reply.Metadata.Logo, Logo)
	}
}

func TestRegistration(t *testing.T) {
	plugin := NewPlugin()
	reply := register(t, plugin, "")
	if reply.Metadata.Name != DisplayName || !reply.Capabilities.RequestInterceptor || !reply.Capabilities.StreamChunkInterceptor || !reply.Capabilities.ResponseInterceptor || !reply.Capabilities.RequestLifecyclePlugin {
		t.Fatalf("registration = %+v", reply)
	}
	// CLIProxyAPI v8.1.18 validPlugin() drops a plugin when any of these is empty,
	// and then sends requests unchanged.
	for field, value := range map[string]string{"name": reply.Metadata.Name, "version": reply.Metadata.Version, "author": reply.Metadata.Author, "repository": reply.Metadata.GitHubRepository} {
		if strings.TrimSpace(value) == "" {
			t.Fatalf("metadata %s is empty", field)
		}
	}
	if !reply.Capabilities.RequestInterceptorOmitBodyAfter || !reply.Capabilities.ResponseInterceptorOmitRequestBodies || !reply.Capabilities.StreamChunkOmitRequestBodiesOnHeaderInit {
		t.Fatalf("the plugin must not receive request bodies it does not read: %+v", reply.Capabilities)
	}
	if reply.SchemaVersion < 13 {
		t.Fatalf("the omit flags need schema 13, got %d", reply.SchemaVersion)
	}
	if reply.SchemaVersion != pluginabi.SchemaVersion {
		t.Fatalf("schema = %d", reply.SchemaVersion)
	}
}

func TestBlocksUntilConfigured(t *testing.T) {
	// No CLIProxyAPI config, so the plugin cannot make its own key either.
	fakeHost(t, t.TempDir(), "-config", "missing.yaml")
	for name, config := range map[string]string{
		"no config":    "",
		"no key file":  "min_length: 8",
		"missing file": "key_file: /nonexistent/key",
		"short key":    "key_file: " + writeKey(t, "abcd"),
		"not hex":      "key_file: " + writeKey(t, strings.Repeat("z", 64)),
		"bad yaml":     "key_file: [",
		"bad rule":     "key_file: " + writeKey(t, strings.Repeat("ab", 32)) + "\nextra_rules: [{id: x, regex: '('}]",
	} {
		t.Run(name, func(t *testing.T) {
			plugin := NewPlugin()
			register(t, plugin, config)
			response := intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{
				RequestID: "r", SourceFormat: "claude", Body: []byte(`{"messages":[]}`),
			})
			if !response.Terminate || response.StatusCode != 500 || !strings.Contains(string(response.ResponseBody), "not configured") {
				t.Fatalf("want a blocked request, got %+v %s", response, response.ResponseBody)
			}
			if strings.Contains(string(response.ResponseBody), strings.Repeat("z", 64)) {
				t.Fatal("the error must not show the key file content")
			}
		})
	}
}

func configured(t *testing.T) *Plugin {
	t.Helper()
	plugin := NewPlugin()
	register(t, plugin, "enabled: true\npriority: 100\nkey_file: "+writeKey(t, strings.Repeat("0f", 32)+"\n"))
	if _, err := plugin.Gateway().current(); err != nil {
		t.Fatal(err)
	}
	return plugin
}

func TestRequestLifecycle(t *testing.T) {
	plugin := configured(t)
	token := fake.GitHubToken(50)
	request := pluginapi.RequestInterceptRequest{
		RequestID: "r1", SourceFormat: "openai", CallerScope: "caller",
		Body: []byte(`{"model":"m","messages":[{"role":"user","content":"token ` + token + `"}]}`),
	}
	before := intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, request)
	redacted := hostApply(t, request.Body, before)
	if before.Terminate || len(before.Body) != 0 || strings.Contains(string(redacted), token) || !strings.Contains(string(redacted), "[[SECRET_") {
		t.Fatalf("before-auth: %+v %s", before, redacted)
	}
	placeholder := strings.SplitN(strings.SplitN(string(redacted), "[[", 2)[1], "]]", 2)[0]
	placeholder = "[[" + placeholder + "]]"

	// After-auth gets no body: nothing changes, and the mapping stays.
	request.Body = nil
	after := intercept(t, plugin, pluginabi.MethodRequestInterceptAfter, request)
	if after.Terminate || len(after.Body) != 0 || len(after.BodyEdits) != 0 {
		t.Fatalf("after-auth: %+v", after)
	}

	response := call[pluginapi.ResponseInterceptResponse](t, plugin, pluginabi.MethodResponseInterceptAfter, pluginapi.ResponseInterceptRequest{
		Kind: pluginapi.ResponseInterceptKindExecution, RequestID: "r1", SourceFormat: "openai",
		Body: []byte(`{"choices":[{"message":{"content":"use ` + placeholder + `"}}]}`),
	})
	if !strings.Contains(string(response.Body), token) {
		t.Fatalf("response not restored: %s", response.Body)
	}

	var restored strings.Builder
	for i, piece := range []string{"run ", placeholder[:7], placeholder[7:], " done"} {
		chunk := call[pluginapi.StreamChunkInterceptResponse](t, plugin, pluginabi.MethodResponseInterceptStreamChunk, pluginapi.StreamChunkInterceptRequest{
			RequestID: "r1", SourceFormat: "openai", ChunkIndex: i,
			Body: []byte(`{"choices":[{"index":0,"delta":{"content":` + quote(piece) + `}}]}`),
		})
		body := chunk.Body
		if len(body) == 0 {
			body = []byte(`{"choices":[{"index":0,"delta":{"content":` + quote(piece) + `}}]}`)
		}
		var event struct {
			Choices []struct {
				Delta struct{ Content string } `json:"delta"`
			} `json:"choices"`
		}
		if err := json.Unmarshal(body, &event); err != nil {
			t.Fatal(err)
		}
		restored.WriteString(event.Choices[0].Delta.Content)
	}
	if restored.String() != "run "+token+" done" {
		t.Fatalf("stream = %q", restored.String())
	}

	if plugin.Gateway().Pending() != 1 {
		t.Fatal("the mapping must stay until completion")
	}
	call[struct{}](t, plugin, pluginabi.MethodRequestComplete, pluginapi.RequestCompletion{RequestID: "r1"})
	if plugin.Gateway().Pending() != 0 {
		t.Fatal("completion must forget the request")
	}
	late := call[pluginapi.ResponseInterceptResponse](t, plugin, pluginabi.MethodResponseInterceptAfter, pluginapi.ResponseInterceptRequest{
		RequestID: "r1", Body: []byte(`{"text":"` + placeholder + `"}`),
	})
	if len(late.Body) != 0 {
		t.Fatal("a completed request must not restore")
	}
}

// hostApply applies a reply the way CLIProxyAPI v8.1.18 does
// (pluginhost.applyRequestBodyEdits): edits must be in range, must not overlap,
// and must give valid JSON. Otherwise the host keeps the original body.
func hostApply(t *testing.T, body []byte, reply pluginapi.RequestInterceptResponse) []byte {
	t.Helper()
	if len(reply.Body) > 0 {
		return reply.Body
	}
	edits := append([]pluginapi.RequestBodyEdit(nil), reply.BodyEdits...)
	sort.SliceStable(edits, func(i, j int) bool { return edits[i].Start < edits[j].Start })
	var out []byte
	cursor := 0
	for _, edit := range edits {
		if edit.Start < cursor || edit.End < edit.Start || edit.End > len(body) {
			t.Fatalf("the host would reject edit %+v", edit)
		}
		out = append(append(out, body[cursor:edit.Start]...), edit.Replacement...)
		cursor = edit.End
	}
	out = append(out, body[cursor:]...)
	if !json.Valid(out) {
		t.Fatalf("the host would reject invalid JSON: %s", out)
	}
	return out
}

func quote(text string) string {
	raw, _ := json.Marshal(text)
	return string(raw)
}

func TestBlockedRequestsUseClientFormat(t *testing.T) {
	plugin := configured(t)
	response := intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{
		RequestID: "r", SourceFormat: "claude", Body: []byte(`{"messages": [`),
	})
	var body struct {
		Type  string `json:"type"`
		Error struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(response.ResponseBody, &body); err != nil {
		t.Fatal(err)
	}
	if !response.Terminate || response.StatusCode != 400 || body.Type != "error" || body.Error.Type != "invalid_request_error" || !strings.Contains(body.Error.Message, "secretguard") {
		t.Fatalf("%+v %s", response, response.ResponseBody)
	}
	if response.ResponseHeaders.Get("Content-Type") != "application/json" {
		t.Fatal("content type")
	}
}

func TestNonJSONBodiesPass(t *testing.T) {
	plugin := configured(t)
	for _, body := range []string{"", "--boundary\r\nContent-Disposition: form-data", "   "} {
		response := intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: "r", Body: []byte(body)})
		if response.Terminate || len(response.Body) != 0 {
			t.Fatalf("%q: %+v", body, response)
		}
	}
}

func TestBadCallsStillBlock(t *testing.T) {
	plugin := configured(t)
	decode := func(raw []byte) pluginapi.RequestInterceptResponse {
		var reply struct {
			Result pluginapi.RequestInterceptResponse
		}
		if err := json.Unmarshal(raw, &reply); err != nil {
			t.Fatal(err)
		}
		return reply.Result
	}
	raw, ok := plugin.Handle(pluginabi.MethodRequestInterceptBefore, []byte(`not json`))
	if response := decode(raw); !ok || !response.Terminate {
		t.Fatalf("undecodable call must block: %s", raw)
	}
	raw, ok = plugin.recovered(pluginabi.MethodRequestInterceptAfter, []byte(`{"SourceFormat":"gemini"}`), "boom")
	if response := decode(raw); !ok || !response.Terminate || !strings.Contains(string(response.ResponseBody), "INTERNAL") {
		t.Fatalf("panic must block in the client format: %s", raw)
	}
	if _, ok := plugin.Handle("no.such.method", nil); ok {
		t.Fatal("unknown methods fail")
	}
}

func TestStaleRequestsAreSwept(t *testing.T) {
	plugin := configured(t)
	gateway := plugin.Gateway()
	clock := time.Unix(1_000_000, 0)
	gateway.now = func() time.Time { return clock }
	send := func(id string, seed uint64) {
		intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{
			RequestID: id, Body: []byte(`{"input":"` + fake.GitHubToken(seed) + `"}`),
		})
	}
	send("old", 60)
	clock = clock.Add(2 * time.Hour)
	send("new", 61)
	if gateway.Pending() != 1 {
		t.Fatalf("pending = %d, want only the new request", gateway.Pending())
	}
}
