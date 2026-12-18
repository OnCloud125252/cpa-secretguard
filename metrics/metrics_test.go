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
	totals := recorder.Snapshot(HistoryMinutes * 60).Totals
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
	snapshot := recorder.Snapshot(HistoryMinutes * 60)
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
	if history := recorder.Snapshot(HistoryMinutes * 60).History; len(history.RequestsScanned) != 0 {
		t.Fatalf("the current minute is not complete: %+v", history)
	}

	// Minute 1: nothing. Minute 2: one blocked request.
	c.at = start.Add(2*time.Minute + 10*time.Second)
	recorder.Blocked("secretguard_internal")
	c.at = start.Add(3*time.Minute + 10*time.Second)
	history := recorder.Snapshot(HistoryMinutes * 60).History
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
	history := recorder.Snapshot(HistoryMinutes * 60).History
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
		history := recorder.Snapshot(test.minutes * 60).History
		if len(history.RequestsScanned) != test.want {
			t.Fatalf("%d minutes: %d in the history, want %d", test.minutes, len(history.RequestsScanned), test.want)
		}
	}
	history := recorder.Snapshot(3 * 60).History
	if history.Start != start.Add(8*time.Minute).Unix() || history.RequestsScanned[2] != 1 {
		t.Fatalf("the history must end with the last complete minute: start %d, %v", history.Start, history.RequestsScanned)
	}
	if got := history.RuleHits["a"]; len(got) != 1 || got[0] != [2]int64{2, 1} {
		t.Fatalf("rule hits = %v", got)
	}
}

func TestImportGoesOnAcrossARestart(t *testing.T) {
	first, c := newRecorder(t)
	start := c.at.Truncate(time.Minute)
	first.Scanned(map[string]int{"a": 2}, false)
	first.Memory(MemorySample{Requests: 10, Data: 5})
	c.at = start.Add(2*time.Minute + 10*time.Second)
	first.Blocked("secretguard_internal")
	saved := first.Export()

	// The next run starts in minute 5: minutes 3 and 4 had no run.
	c.at = start.Add(5*time.Minute + 20*time.Second)
	next := New(c.now)
	next.Import(saved)
	next.Scanned(nil, false)
	c.at = start.Add(7*time.Minute + 10*time.Second)
	history := next.Snapshot(HistoryMinutes * 60).History
	if history.Start != start.Unix() || len(history.RequestsScanned) != 7 {
		t.Fatalf("start %d, %d minutes", history.Start, len(history.RequestsScanned))
	}
	if got := history.RequestsScanned; got[0] != 1 || got[5] != 1 {
		t.Fatalf("scanned = %v", got)
	}
	if history.RequestsBlocked[2] != 1 || history.MemoryBytesMax[0] != 15 || history.MemoryDataBytes[0] != 5 {
		t.Fatalf("the earlier run must keep its blocked requests and memory: %+v", history)
	}
	if got := history.RuleHits["a"]; len(got) != 1 || got[0] != [2]int64{0, 2} {
		t.Fatalf("rule hits = %v", got)
	}
	if want := [][2]int64{{3, 5}}; !reflect.DeepEqual(history.Stopped, want) {
		t.Fatalf("stopped = %v, want %v", history.Stopped, want)
	}
	if next.Snapshot(HistoryMinutes*60).Totals.RequestsScanned != 1 {
		t.Fatal("the totals count this run only")
	}

	// A third run keeps both gaps of the runs before it.
	c.at = start.Add(9*time.Minute + 5*time.Second)
	again := next.Export()
	c.at = start.Add(12 * time.Minute)
	third := New(c.now)
	third.Import(again)
	c.at = c.at.Add(time.Minute)
	if want := [][2]int64{{3, 5}, {10, 12}}; !reflect.DeepEqual(third.Snapshot(HistoryMinutes*60).History.Stopped, want) {
		t.Fatalf("stopped = %v, want %v", third.Snapshot(HistoryMinutes*60).History.Stopped, want)
	}
}

func TestImportLeavesOutOldMinutes(t *testing.T) {
	first, c := newRecorder(t)
	first.Scanned(nil, false)
	c.at = c.at.Add(10 * time.Minute)
	first.Scanned(nil, false)
	saved := first.Export()

	c.at = c.at.Add((HistoryMinutes - 5) * time.Minute)
	next := New(c.now)
	next.Import(saved)
	c.at = c.at.Add(time.Minute)
	history := next.Snapshot(HistoryMinutes * 60).History
	var total uint64
	for _, count := range history.RequestsScanned {
		total += count
	}
	if total != 1 || len(history.RequestsScanned) != HistoryMinutes {
		t.Fatalf("only the request inside the window stays: total %d, %d minutes", total, len(history.RequestsScanned))
	}
}

func TestHistoryWithoutEarlierRunsHasNoGap(t *testing.T) {
	recorder, c := newRecorder(t)
	c.at = c.at.Add(5 * time.Minute)
	if history := recorder.Snapshot(HistoryMinutes * 60).History; len(history.Stopped) != 0 || len(history.RequestsScanned) != 5 {
		t.Fatalf("history = %+v", history)
	}
}

func TestHourHistory(t *testing.T) {
	recorder, c := newRecorder(t)
	hour := c.at.Truncate(time.Hour)
	recorder.Scanned(map[string]int{"a": 1}, false)
	recorder.Memory(MemorySample{Data: 7})
	c.at = c.at.Add(20 * time.Minute)
	recorder.Scanned(nil, true)
	recorder.Blocked("secretguard_internal")
	recorder.Memory(MemorySample{Data: 5})
	c.at = hour.Add(2*time.Hour + 5*time.Minute)

	if recorder.Snapshot(HistoryMinutes*60).Hours != nil {
		t.Fatal("the hour history comes only for a range above the minute history")
	}
	hours := recorder.Snapshot(HistoryMinutes*60 + 1).Hours
	if hours == nil || hours.IntervalSeconds != 3600 || hours.Start != hour.Unix() || len(hours.RequestsScanned) != 2 {
		t.Fatalf("hours = %+v", hours)
	}
	if hours.RequestsScanned[0] != 2 || hours.RequestsExposed[0] != 1 || hours.RequestsBlocked[0] != 1 || hours.MemoryDataBytes[0] != 7 {
		t.Fatalf("the first hour must sum its minutes and keep its highest memory: %+v", hours)
	}
	if got := hours.RuleHits["a"]; len(got) != 1 || got[0] != [2]int64{0, 1} {
		t.Fatalf("rule hits = %v", got)
	}
	if long := recorder.Snapshot(HistoryHours * 3600 * 2).Hours; len(long.RequestsScanned) != 2 {
		t.Fatalf("the hour history starts with the first run: %d hours", len(long.RequestsScanned))
	}
}

func TestHourHistoryGoesOnAcrossRestartsForDays(t *testing.T) {
	first, c := newRecorder(t)
	hour := c.at.Truncate(time.Hour)
	first.Scanned(nil, false)
	c.at = hour.Add(30 * time.Minute)
	saved := first.Export()

	// The next run starts 3 days later, after the minute history ends.
	c.at = hour.Add(72*time.Hour + 10*time.Minute)
	next := New(c.now)
	next.Import(saved)
	next.Scanned(nil, false)
	c.at = c.at.Add(time.Hour)
	hours := next.Snapshot(HistoryHours * 3600).Hours
	if hours.Start != hour.Unix() || len(hours.RequestsScanned) != 73 || hours.RequestsScanned[0] != 1 || hours.RequestsScanned[72] != 1 {
		t.Fatalf("hours: start %d, %d hours, %v", hours.Start, len(hours.RequestsScanned), hours.RequestsScanned)
	}
	if want := [][2]int64{{1, 72}}; !reflect.DeepEqual(hours.Stopped, want) {
		t.Fatalf("stopped = %v, want %v", hours.Stopped, want)
	}
	if minutes := next.Snapshot(HistoryMinutes * 60).History; minutes.Start/60 < hour.Add(24*time.Hour).Unix()/60 {
		t.Fatal("the minute history keeps 48 hours only")
	}

	// 31 days later, the first run is out of the hour history.
	c.at = hour.Add(31 * 24 * time.Hour)
	last := New(c.now)
	last.Import(next.Export())
	c.at = c.at.Add(time.Hour)
	if hours := last.Snapshot(HistoryHours * 3600).Hours; hours.Start != hour.Add(72*time.Hour).Unix() || hours.RequestsScanned[0] != 1 {
		t.Fatalf("the history must start with the second run: start %d, %v", hours.Start, hours.RequestsScanned[:2])
	}
}
