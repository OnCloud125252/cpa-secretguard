package gateway

import (
	"encoding/json"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginabi"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"

	"secretguard/internal/fake"
)

func manage(t *testing.T, plugin *Plugin, method, path string, body any, headers http.Header) pluginapi.ManagementResponse {
	t.Helper()
	var raw []byte
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		raw = encoded
	}
	return call[pluginapi.ManagementResponse](t, plugin, pluginabi.MethodManagementHandle, pluginapi.ManagementRequest{
		Method: method, Path: path, Headers: headers, Body: raw,
	})
}

func decodeJSON[T any](t *testing.T, response pluginapi.ManagementResponse) T {
	t.Helper()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status %d: %s", response.StatusCode, response.Body)
	}
	var value T
	if err := json.Unmarshal(response.Body, &value); err != nil {
		t.Fatalf("%v: %s", err, response.Body)
	}
	return value
}

func status(t *testing.T, plugin *Plugin) Status {
	t.Helper()
	return decodeJSON[Status](t, manage(t, plugin, http.MethodGet, statusPath, nil, nil))
}

func TestRegistrationHasThePageAndNoGenericForm(t *testing.T) {
	plugin := NewPlugin()
	reply := register(t, plugin, "")
	if !reply.Capabilities.ManagementAPI {
		t.Fatal("the page needs the management API")
	}
	if len(reply.Metadata.ConfigFields) != 0 {
		t.Fatal("the page edits the settings: the management center form must not")
	}
	routes := call[managementRegistration](t, plugin, pluginabi.MethodManagementRegister, map[string]any{})
	want := map[string]bool{"GET " + statusPath: false, "POST " + validatePath: false, "POST " + testPath: false}
	for _, route := range routes.Routes {
		want[route.Method+" "+route.Path] = true
	}
	for route, found := range want {
		if !found {
			t.Errorf("route %s is missing", route)
		}
	}
	menus := 0
	for _, resource := range routes.Resources {
		if resource.Menu != "" {
			menus++
			if resource.Path != dashboardPath {
				t.Errorf("menu on %s", resource.Path)
			}
		}
	}
	if menus != 1 {
		t.Fatalf("want one menu entry, got %d", menus)
	}
}

// Every file that the page loads must be a registered resource: CLIProxyAPI
// serves exact paths only.
func TestEveryLinkedAssetIsServed(t *testing.T) {
	links := regexp.MustCompile(`(?:href|src)="([^":]+)"|from '(\./[^']+)'`)
	for route, file := range assets {
		base := route
		if route == dashboardPath {
			base = resourcePrefix + "/index.html"
		}
		for _, match := range links.FindAllStringSubmatch(string(file.body), -1) {
			target := match[1] + match[2]
			if strings.HasPrefix(target, "data") {
				continue
			}
			resolved := path.Join(path.Dir(base), target)
			if _, ok := assets[resolved]; !ok {
				t.Errorf("%s links %s, which is not served", route, resolved)
			}
		}
	}
	if _, ok := assets[resourcePrefix+"/js/main.js"]; !ok {
		t.Fatal("main.js is not served")
	}
	for route := range assets {
		if strings.Contains(route, "/demo/") || strings.Contains(route, "/test/") || strings.HasSuffix(route, "package.json") {
			t.Errorf("%s must not be in the plugin", route)
		}
	}
}

func TestAssetHeaders(t *testing.T) {
	plugin := configured(t)
	page := manage(t, plugin, http.MethodGet, dashboardPath, nil, nil)
	if page.StatusCode != http.StatusOK || !strings.HasPrefix(page.Headers.Get("Content-Type"), "text/html") {
		t.Fatalf("page: %d %v", page.StatusCode, page.Headers)
	}
	if !strings.Contains(page.Headers.Get("Content-Security-Policy"), "script-src 'self'") || page.Headers.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("security headers: %v", page.Headers)
	}
	script := manage(t, plugin, http.MethodGet, resourcePrefix+"/js/main.js", nil, nil)
	if script.Headers.Get("Content-Type") != "text/javascript; charset=utf-8" {
		t.Fatalf("module scripts need a JavaScript type: %v", script.Headers)
	}
	again := manage(t, plugin, http.MethodGet, dashboardPath, nil, http.Header{"If-None-Match": {page.Headers.Get("Etag")}})
	if again.StatusCode != http.StatusNotModified || len(again.Body) != 0 {
		t.Fatalf("unchanged file: %d", again.StatusCode)
	}
	if missing := manage(t, plugin, http.MethodGet, resourcePrefix+"/nothing", nil, nil); missing.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown path: %d", missing.StatusCode)
	}
}

func TestStatusCounts(t *testing.T) {
	plugin := configured(t)
	send := func(id, text string) {
		intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{
			RequestID: id, SourceFormat: "openai", Body: []byte(`{"messages":[{"role":"user","content":` + quote(text) + `}]}`),
		})
	}
	send("plain", "no secret here")
	send("secret", "token "+fake.GitHubToken(80)+" and "+fake.AWSKeyID(81))
	intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: "bad", SourceFormat: "openai", Body: []byte(`{"messages": [`)})
	call[struct{}](t, plugin, pluginabi.MethodRequestComplete, pluginapi.RequestCompletion{RequestID: "plain", Outcome: pluginapi.RequestCompletionCanceled})
	call[struct{}](t, plugin, pluginabi.MethodRequestComplete, pluginapi.RequestCompletion{RequestID: "bad", Outcome: pluginapi.RequestCompletionRejected})

	got := status(t, plugin)
	counters := got.Counters
	if counters.RequestsScanned != 2 || counters.RequestsWithSecrets != 1 || counters.SecretsReplaced != 2 || counters.Canceled != 1 {
		t.Fatalf("counters = %+v", counters)
	}
	if counters.Blocked["secretguard_malformed_json"] != 1 {
		t.Fatalf("blocked = %v", counters.Blocked)
	}
	if got.Memory.InFlight != 1 || got.Memory.InFlightWithSecrets != 1 {
		t.Fatalf("in flight = %+v", got.Memory)
	}
	var hits uint64
	for _, rule := range got.Rules {
		hits += rule.Hits
	}
	if hits != counters.SecretsReplaced {
		t.Fatalf("rule hits %d must add up to secrets replaced %d", hits, counters.SecretsReplaced)
	}
	if !got.Config.OK || got.Config.Generation != 1 || got.Config.Effective == nil || got.Config.Effective.MinLength != 8 || got.Config.Key.Source != "file" {
		t.Fatalf("config = %+v", got.Config)
	}
	if got.Memory.MemoryBytes == 0 || got.Memory.MemoryLimitBytes != 256<<20 {
		t.Fatalf("memory = %+v", got.Memory)
	}
	raw := string(manage(t, plugin, http.MethodGet, statusPath, nil, nil).Body)
	if strings.Contains(raw, fake.GitHubToken(80)) {
		t.Fatal("the status must never hold a secret")
	}
}

func TestStatusOfBrokenSettings(t *testing.T) {
	plugin := NewPlugin()
	register(t, plugin, "key_file: /nonexistent/key")
	got := status(t, plugin)
	if got.Config.OK || !strings.Contains(got.Config.Error, "/nonexistent/key") || got.Config.Effective != nil {
		t.Fatalf("config = %+v", got.Config)
	}
	if got.Config.Key.Source != "file" || got.Config.Key.Path != "/nonexistent/key" {
		t.Fatalf("the key must name the file that fails: %+v", got.Config.Key)
	}
}

func TestValidate(t *testing.T) {
	key := writeKey(t, strings.Repeat("0f", 32))
	for name, test := range map[string]struct {
		settings string
		field    string
	}{
		"bad key file":          {`{"key_file":"/nonexistent/key"}`, "key_file"},
		"negative number":       {`{"key_file":` + quote(key) + `,"min_length":-1}`, "min_length"},
		"bad allow pattern":     {`{"key_file":` + quote(key) + `,"allow":["ok","("]}`, "allow.1"},
		"unknown rule":          {`{"key_file":` + quote(key) + `,"disabled_rules":["github-pat","no-such-rule"]}`, "disabled_rules.1"},
		"bad group":             {`{"key_file":` + quote(key) + `,"extra_rules":[{"id":"x","regex":"a(b)","secret_group":2}]}`, "extra_rules.0.secret_group"},
		"entropy above 8":       {`{"key_file":` + quote(key) + `,"extra_rules":[{"id":"x","regex":"a","entropy":9}]}`, "extra_rules.0.entropy"},
		"existing rule ID":      {`{"key_file":` + quote(key) + `,"extra_rules":[{"id":"github-pat","regex":"a"}]}`, "extra_rules.0.id"},
		"duplicate extra ID":    {`{"key_file":` + quote(key) + `,"extra_rules":[{"id":"x","regex":"a"},{"id":"x","regex":"b"}]}`, "extra_rules.1.id"},
		"extra rule turned off": {`{"key_file":` + quote(key) + `,"disabled_rules":["x"],"extra_rules":[{"id":"x","regex":"a"}]}`, "disabled_rules.0"},
	} {
		t.Run(name, func(t *testing.T) {
			result := Validate([]byte(test.settings))
			if result.OK || len(result.Errors) == 0 || result.Errors[0].Field != test.field {
				t.Fatalf("result = %+v, want field %s", result, test.field)
			}
		})
	}
	ok := Validate([]byte(`{"enabled":true,"priority":100,"key_file":` + quote(key) + `,"min_length":12,"allow":["(?i)sk-test-[a-z0-9]+"],` +
		`"disabled_rules":["generic-api-key","sk-prefixed-key","private-key"],` +
		`"extra_rules":[{"id":"internal-token","regex":"\\b(itk_[A-Za-z0-9]{32})\\b","secret_group":1,"keywords":["itk_"],"entropy":3}]}`))
	if !ok.OK {
		t.Fatalf("valid settings: %+v", ok)
	}
}

func TestTestEndpoint(t *testing.T) {
	plugin := configured(t)
	key := writeKey(t, strings.Repeat("0f", 32))
	token := fake.GitHubToken(90)
	allowed := "itk_" + fake.Random(91, 32)
	settings := json.RawMessage(`{"key_file":` + quote(key) + `,"min_length":45,` +
		`"allow":["itk_.*"],"extra_rules":[{"id":"internal-token","regex":"itk_[A-Za-z0-9]{32}","keywords":["itk_"]}]}`)
	result := decodeJSON[TestResult](t, manage(t, plugin, http.MethodPost, testPath, TestRequest{Settings: settings, Value: "a " + token + " b " + allowed}, nil))
	if !result.OK || len(result.Findings) != 2 {
		t.Fatalf("result = %+v", result)
	}
	reasons := map[string]TestFinding{}
	for _, finding := range result.Findings {
		reasons[finding.Match] = finding
	}
	// 40 characters, below the minimum of 45 in these settings.
	if finding := reasons[token]; finding.Replaced || finding.Reason != "too_short" || finding.Rule != "github-pat" {
		t.Fatalf("token: %+v", finding)
	}
	if finding := reasons[allowed]; finding.Replaced || finding.Reason != "allowed" || finding.Allow != "itk_.*" {
		t.Fatalf("allowed: %+v", finding)
	}
	broken := decodeJSON[TestResult](t, manage(t, plugin, http.MethodPost, testPath, TestRequest{Settings: json.RawMessage(`{"allow":["("]}`), Value: "x"}, nil))
	if broken.OK || len(broken.Errors) == 0 {
		t.Fatalf("broken settings: %+v", broken)
	}
}

func TestStopIsRecorded(t *testing.T) {
	work := t.TempDir()
	fakeHost(t, work)
	writeFile(t, filepath.Join(work, "config.yaml"), "plugins:\n  dir: plugins\n")
	plugin := NewPlugin()
	register(t, plugin, "key_file: "+writeKey(t, strings.Repeat("0f", 32)))
	intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{
		RequestID: "open", Body: []byte(`{"input":"` + fake.GitHubToken(95) + `"}`),
	})
	intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{RequestID: "cut", Body: []byte(`{"input":"x"}`)})
	call[struct{}](t, plugin, pluginabi.MethodRequestComplete, pluginapi.RequestCompletion{RequestID: "cut", Outcome: pluginapi.RequestCompletionCanceled})
	plugin.Shutdown()

	next := NewPlugin()
	register(t, next, "key_file: "+writeKey(t, strings.Repeat("0f", 32)))
	stops := status(t, next).Stops
	if stops.Error != "" || len(stops.Items) != 1 {
		t.Fatalf("stops = %+v", stops)
	}
	stop := stops.Items[0]
	if !stop.Clean || stop.RequestsCut != 2 || stop.RequestsCutWithSecrets != 1 || stop.StoppedAt.Before(stop.StartedAt) {
		t.Fatalf("stop = %+v", stop)
	}
	if _, err := os.Stat(filepath.Join(work, "plugins", "data", Name, "runs", "runs.json")); err != nil {
		t.Fatal(err)
	}
}

func TestStopHistoryWithoutDataDirectory(t *testing.T) {
	fakeHost(t, t.TempDir(), "-config", "missing.yaml")
	plugin := configured(t)
	if stops := status(t, plugin).Stops; stops.Error == "" || stops.Items == nil {
		t.Fatalf("stops = %+v", stops)
	}
}

func TestConfigGenerationGrows(t *testing.T) {
	plugin := configured(t)
	before := status(t, plugin).Config
	time.Sleep(time.Millisecond)
	call[registration](t, plugin, pluginabi.MethodPluginReconfigure, map[string]any{"config_yaml": []byte("key_file: /nonexistent/key")})
	after := status(t, plugin).Config
	if after.Generation != before.Generation+1 || !after.AppliedAt.After(before.AppliedAt) || after.OK {
		t.Fatalf("before %+v, after %+v", before, after)
	}
}
