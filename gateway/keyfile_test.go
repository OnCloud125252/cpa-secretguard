package gateway

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginabi"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"

	"secretguard/internal/fake"
)

// fakeHost makes the plugin see a CLIProxyAPI that runs in workDir with args.
func fakeHost(t *testing.T, workDir string, args ...string) {
	t.Helper()
	oldArgs, oldWorkDir := hostArgs, hostWorkDir
	hostArgs = func() []string { return append([]string{"CLIProxyAPI"}, args...) }
	hostWorkDir = func() (string, error) { return workDir, nil }
	t.Cleanup(func() { hostArgs, hostWorkDir = oldArgs, oldWorkDir })
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestGeneratedKeyPath(t *testing.T) {
	work := t.TempDir()
	other := t.TempDir()
	writeFile(t, filepath.Join(work, "config.yaml"), "plugins:\n  enabled: true\n")
	writeFile(t, filepath.Join(work, "data", "config.yaml"), "plugins:\n  dir: custom/plugins\n")
	writeFile(t, filepath.Join(other, "cpa.yaml"), "plugins:\n  dir: "+other+"/abs\n")
	cases := []struct {
		args []string
		want string
	}{
		{nil, filepath.Join(work, "plugins", "data", "secretguard", "key")},
		{[]string{"-config", "data/config.yaml"}, filepath.Join(work, "custom", "plugins", "data", "secretguard", "key")},
		{[]string{"--config=" + filepath.Join(other, "cpa.yaml")}, filepath.Join(other, "abs", "data", "secretguard", "key")},
	}
	for _, test := range cases {
		fakeHost(t, work, test.args...)
		got, err := generatedKeyPath()
		if err != nil || got != test.want {
			t.Fatalf("args %v: got %q, %v, want %q", test.args, got, err, test.want)
		}
	}
	fakeHost(t, work, "-config", "missing.yaml")
	if _, err := generatedKeyPath(); err == nil {
		t.Fatal("a missing CLIProxyAPI config must be an error")
	}
}

func TestGeneratedKeyIsMadeOnceAndKept(t *testing.T) {
	work := t.TempDir()
	writeFile(t, filepath.Join(work, "config.yaml"), "plugins:\n  dir: plugins\n")
	fakeHost(t, work)
	path := filepath.Join(work, "plugins", "data", "secretguard", "key")

	keys := make([][]byte, 16)
	var group sync.WaitGroup
	for i := range keys {
		group.Go(func() {
			key, err := loadKey("")
			if err != nil {
				t.Error(err)
			}
			keys[i] = key
		})
	}
	group.Wait()
	for _, key := range keys[1:] {
		if !bytes.Equal(key, keys[0]) || len(key) != 32 {
			t.Fatal("every caller must get the same 32-byte key")
		}
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	// Windows has no Unix modes: the key file gets the access list of its directory.
	if runtime.GOOS != "windows" {
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("key file mode %v", info.Mode())
		}
		if dir, _ := os.Stat(filepath.Dir(path)); dir.Mode().Perm() != 0o700 {
			t.Fatalf("key directory mode %v", dir.Mode())
		}
	}
	again, err := loadKey("")
	if err != nil || !bytes.Equal(again, keys[0]) {
		t.Fatal("a restart must read the same key")
	}
	leftovers, _ := filepath.Glob(filepath.Join(filepath.Dir(path), ".key-*"))
	if len(leftovers) != 0 {
		t.Fatalf("temporary files left: %v", leftovers)
	}
}

func TestBrokenGeneratedKeyIsNotReplaced(t *testing.T) {
	work := t.TempDir()
	writeFile(t, filepath.Join(work, "config.yaml"), "")
	fakeHost(t, work)
	path := filepath.Join(work, "plugins", "data", "secretguard", "key")
	writeFile(t, path, "not a key")
	if _, err := loadKey(""); err == nil || !strings.Contains(err.Error(), path) {
		t.Fatalf("want an error that names %s, got %v", path, err)
	}
	if content, _ := os.ReadFile(path); string(content) != "not a key" {
		t.Fatal("the plugin must not overwrite a key file")
	}
}

func TestPluginWorksWithoutKeyFile(t *testing.T) {
	work := t.TempDir()
	writeFile(t, filepath.Join(work, "config.yaml"), "plugins:\n  enabled: true\n")
	fakeHost(t, work)
	plugin := NewPlugin()
	// The store installer writes only these two keys.
	register(t, plugin, "enabled: true\npriority: 1\n")
	token := fake.GitHubToken(90)
	request := pluginapi.RequestInterceptRequest{RequestID: "r", SourceFormat: "openai",
		Body: []byte(`{"messages":[{"role":"user","content":"token ` + token + `"}]}`)}
	response := intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, request)
	redacted := hostApply(t, request.Body, response)
	if response.Terminate || strings.Contains(string(redacted), token) {
		t.Fatalf("want a redacted request, got %+v %s", response, response.ResponseBody)
	}
}

func TestNoKeyAndNoDataDirectoryBlocks(t *testing.T) {
	fakeHost(t, t.TempDir(), "-config", "missing.yaml")
	plugin := NewPlugin()
	register(t, plugin, "enabled: true\n")
	response := intercept(t, plugin, pluginabi.MethodRequestInterceptBefore, pluginapi.RequestInterceptRequest{
		RequestID: "r", SourceFormat: "claude", Body: []byte(`{"messages":[]}`)})
	if !response.Terminate || response.StatusCode != 500 || !strings.Contains(string(response.ResponseBody), "key_file is not set") {
		t.Fatalf("want a blocked request that explains the key, got %+v %s", response, response.ResponseBody)
	}
}
