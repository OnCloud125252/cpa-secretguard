package metrics

import (
	"reflect"
	"testing"
	"time"
)

type clock struct{ at time.Time }

func (c *clock) now() time.Time { return c.at }

func newRecorder(t *testing.T) (*Recorder, *clock) {
	t.Helper()
	// 10:00:30, half a minute into a minute.
	c := &clock{at: time.Unix(1_800_000_000, 0).Truncate(time.Minute).Add(30 * time.Second)}
	return New(c.now), c
}

func TestTotals(t *testing.T) {
	recorder, _ := newRecorder(t)
	recorder.Scanned(nil, false)
	recorder.Scanned(map[string]int{"github-pat": 2, "jwt": 1}, true)
	recorder.Blocked("secretguard_malformed_json")
	recorder.Restored(3, false)
	recorder.Restored(4, true)
	recorder.Restored(0, true)
	recorder.Canceled()
	recorder.Expired(2)
	totals := recorder.Snapshot(HistoryMinutes).Totals
	want := Totals{
		RequestsScanned: 2, RequestsWithSecrets: 1, SecretsReplaced: 3, RequestsExposed: 1,
		RestoredResponse: 3, RestoredStream: 4, Canceled: 1, Expired: 2,
	}
	if totals.Blocked["secretguard_malformed_json"] != 1 {
		t.Fatalf("blocked = %v", totals.Blocked)
	}
	totals.Blocked = nil
	if !reflect.DeepEqual(totals, want) {
		t.Fatalf("totals = %+v, want %+v", totals, want)
	}
}

func TestRuleHitsAddUpToSecretsReplaced(t *testing.T) {
	recorder, _ := newRecorder(t)
	recorder.Scanned(map[string]int{"a": 2, "b": 1}, false)
	recorder.Scanned(map[string]int{"a": 1}, false)
	snapshot := recorder.Snapshot(HistoryMinutes)
	var sum uint64
	for _, hits := range snapshot.RuleHits {
		sum += hits
	}
	if sum != snapshot.Totals.SecretsReplaced || snapshot.RuleHits["a"] != 3 {
		t.Fatalf("rule hits %v, secrets replaced %d", snapshot.RuleHits, snapshot.Totals.SecretsReplaced)
	}
}

func TestHistoryHasCompleteMinutesOnly(t *testing.T) {
	recorder, c := newRecorder(t)
	start := c.at.Truncate(time.Minute)
	recorder.Scanned(map[string]int{"a": 1}, true)
	recorder.Memory(MemorySample{Requests: 40, Cache: 15, Data: 5, Free: 30, Runtime: 10})
	recorder.Memory(MemorySample{Requests: 5, Cache: 15, Data: 5, Free: 20, Runtime: 10})
	if history := recorder.Snapshot(HistoryMinutes).History; len(history.RequestsScanned) != 0 {
		t.Fatalf("the current minute is not complete: %+v", history)
	}

	// Minute 1: nothing. Minute 2: one blocked request.
	c.at = start.Add(2*time.Minute + 10*time.Second)
	recorder.Blocked("secretguard_internal")
	c.at = start.Add(3*time.Minute + 10*time.Second)
	history := recorder.Snapshot(HistoryMinutes).History
	if history.Start != start.Unix() || history.IntervalSeconds != 60 {
		t.Fatalf("start = %d", history.Start)
	}
	if got := history.RequestsScanned; len(got) != 3 || got[0] != 1 || got[1] != 0 || got[2] != 0 {
		t.Fatalf("scanned = %v", got)
	}
	if got := history.RequestsBlocked; got[2] != 1 {
		t.Fatalf("blocked = %v", got)
	}
	if got := history.MemoryBytesMax; got[0] != 100 {
		t.Fatalf("memory = %v", got)
	}
	if history.MemoryRequestsBytes[0] != 40 || history.MemoryCacheBytes[0] != 15 || history.MemoryDataBytes[0] != 5 || history.MemoryFreeBytes[0] != 30 || history.MemoryRuntimeBytes[0] != 10 {
		t.Fatalf("the parts must come from the highest sample: %+v", history)
	}
	if got := history.RequestsExposed; got[0] != 1 || got[1] != 0 {
		t.Fatalf("exposed = %v", got)
	}
	if got := history.RuleHits["a"]; len(got) != 1 || got[0] != [2]int64{0, 1} {
		t.Fatalf("rule hits = %v", got)
	}
}

func TestHistoryKeepsTheLastDay(t *testing.T) {
	recorder, c := newRecorder(t)
	start := c.at.Truncate(time.Minute)
	recorder.Scanned(nil, false)
	// More than a day later, the first minute is out of the window and its slot
	// is reused.
	c.at = start.Add((HistoryMinutes + 5) * time.Minute)
	recorder.Scanned(nil, false)
	c.at = c.at.Add(time.Minute)
	history := recorder.Snapshot(HistoryMinutes).History
	if len(history.RequestsScanned) != HistoryMinutes {
		t.Fatalf("history has %d minutes", len(history.RequestsScanned))
	}
	var total uint64
	for _, count := range history.RequestsScanned {
		total += count
	}
	if total != 1 || history.RequestsScanned[HistoryMinutes-1] != 1 {
		t.Fatalf("only the recent request stays: total %d", total)
	}
}

func TestSnapshotKeepsTheAskedMinutes(t *testing.T) {
	recorder, c := newRecorder(t)
	start := c.at.Truncate(time.Minute)
	c.at = start.Add(10*time.Minute + 10*time.Second)
	recorder.Scanned(map[string]int{"a": 1}, false)
	c.at = c.at.Add(time.Minute)
	for _, test := range []struct{ minutes, want int }{{3, 3}, {0, 0}, {-5, 0}, {HistoryMinutes * 2, 11}} {
		history := recorder.Snapshot(test.minutes).History
		if len(history.RequestsScanned) != test.want {
			t.Fatalf("%d minutes: %d in the history, want %d", test.minutes, len(history.RequestsScanned), test.want)
		}
	}
	history := recorder.Snapshot(3).History
	if history.Start != start.Add(8*time.Minute).Unix() || history.RequestsScanned[2] != 1 {
		t.Fatalf("the history must end with the last complete minute: start %d, %v", history.Start, history.RequestsScanned)
	}
	if got := history.RuleHits["a"]; len(got) != 1 || got[0] != [2]int64{2, 1} {
		t.Fatalf("rule hits = %v", got)
	}
}
