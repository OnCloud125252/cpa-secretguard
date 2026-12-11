package gateway

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginabi"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"

	"secretguard/internal/fake"
)

// memoryBody returns a Claude request of about size bytes: an image, or text in
// tool results, with one secret.
func memoryBody(size int, image bool) []byte {
	token := fake.GitHubToken(70)
	var block map[string]any
	if image {
		data := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("\x89PNG", size/5)))
		block = map[string]any{"type": "image", "source": map[string]any{"type": "base64", "media_type": "image/png", "data": data}}
	} else {
		line := "drwxr-xr-x 2 user staff 64 Dec 11 12:00 some-directory-name\n"
		block = map[string]any{"type": "tool_result", "tool_use_id": "t", "content": strings.Repeat(line, size/len(line))}
	}
	body, _ := json.Marshal(map[string]any{"model": "m", "messages": []any{
		map[string]any{"role": "user", "content": []any{block, map[string]any{"type": "text", "text": "token " + token}}},
	}})
	return body
}

// TestMemoryPerRequest reports the heap the plugin uses for one request hook
// call, as CLIProxyAPI makes it. Run with SECRETGUARD_MEMORY=1.
func TestMemoryPerRequest(t *testing.T) {
	if os.Getenv("SECRETGUARD_MEMORY") == "" {
		t.Skip("set SECRETGUARD_MEMORY=1")
	}
	plugin := configured(t)
	for _, image := range []bool{false, true} {
		for _, mib := range []int{4, 16, 32} {
			body := memoryBody(mib<<20, image)
			call, _ := json.Marshal(pluginapi.RequestInterceptRequest{RequestID: "m", SourceFormat: "claude", Body: body})
			runtime.GC()
			var before runtime.MemStats
			runtime.ReadMemStats(&before)
			var peak atomic.Uint64
			done := make(chan struct{})
			go func() {
				var stats runtime.MemStats
				for {
					select {
					case <-done:
						return
					default:
					}
					runtime.ReadMemStats(&stats)
					if stats.HeapInuse > peak.Load() {
						peak.Store(stats.HeapInuse)
					}
					time.Sleep(time.Millisecond)
				}
			}()
			start := time.Now()
			reply, _ := plugin.Handle(pluginabi.MethodRequestInterceptBefore, call)
			elapsed := time.Since(start)
			close(done)
			var after runtime.MemStats
			runtime.ReadMemStats(&after)
			kind := "text "
			if image {
				kind = "image"
			}
			fmt.Printf("%s %3d MiB: call %4d MiB, allocated %5d MiB, peak heap +%5d MiB, reply %4d MiB, %s\n", kind, mib,
				len(call)>>20, (after.TotalAlloc-before.TotalAlloc)>>20, (peak.Load()-before.HeapInuse)>>20, len(reply)>>20, elapsed.Round(time.Millisecond))
			plugin.Gateway().Complete(pluginapi.RequestCompletion{RequestID: "m"})
		}
	}
}
