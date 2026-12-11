package main

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// requestExporter keeps, for each target size, the smallest recorded request at
// or above it, plus the largest request. It writes them for load tests against a
// real gateway. Only requests that first went to a Claude model are kept, so a
// load test sends the data to no provider that did not see it before.
type requestExporter struct {
	mu      sync.Mutex
	targets []int
	best    map[int][]byte
	largest []byte
}

// exporter is set by -export. Then the replay only collects requests.
var exporter *requestExporter

func newRequestExporter(sizesMiB string) (*requestExporter, error) {
	exporter := &requestExporter{best: map[int][]byte{}}
	for _, field := range strings.Split(sizesMiB, ",") {
		mib, err := strconv.ParseFloat(strings.TrimSpace(field), 64)
		if err != nil || mib <= 0 {
			return nil, fmt.Errorf("bad size %q", field)
		}
		exporter.targets = append(exporter.targets, int(mib*(1<<20)))
	}
	sort.Ints(exporter.targets)
	return exporter, nil
}

func (e *requestExporter) consider(model string, body []byte) {
	if !strings.Contains(strings.ToLower(model), "claude") {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, target := range e.targets {
		if current, ok := e.best[target]; len(body) >= target && (!ok || len(body) < len(current)) {
			e.best[target] = append([]byte(nil), body...)
		}
	}
	if len(body) > len(e.largest) {
		e.largest = append([]byte(nil), body...)
	}
}

// write saves the requests as request-<bytes>.json, readable by the owner only.
// They hold real conversation history: delete them after the test.
func (e *requestExporter) write(directory string) error {
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return err
	}
	seen := map[int]bool{}
	bodies := append([][]byte{e.largest}, func() [][]byte {
		var out [][]byte
		for _, target := range e.targets {
			out = append(out, e.best[target])
		}
		return out
	}()...)
	for _, body := range bodies {
		if len(body) == 0 || seen[len(body)] {
			continue
		}
		seen[len(body)] = true
		path := filepath.Join(directory, fmt.Sprintf("request-%09d.json", len(body)))
		if err := os.WriteFile(path, body, 0o600); err != nil {
			return err
		}
		fmt.Printf("%s %.1f MiB\n", path, float64(len(body))/(1<<20))
	}
	return nil
}
