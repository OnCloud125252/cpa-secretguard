package runs

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

type clock struct{ at time.Time }

func (c *clock) now() time.Time { return c.at }

func newClock() *clock {
	return &clock{at: time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)}
}

func open(t *testing.T, dir string, c *clock) *Store {
	t.Helper()
	store, err := Open(dir, c.now)
	if err != nil {
		t.Fatal(err)
	}
	// Windows cannot remove the test directory while a lock file in it is open.
	t.Cleanup(func() { store.liveness.Close() })
	return store
}

// crash ends a run the way a kill does: the process lock goes away, and no
// stop is written.
func crash(store *Store) {
	store.liveness.Close()
}

func TestCleanStop(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	store := open(t, dir, c)
	c.at = c.at.Add(time.Hour)
	if err := store.Close(3, 1); err != nil {
		t.Fatal(err)
	}
	next := open(t, dir, c)
	defer next.Close(0, 0)
	stops, err := next.Stops()
	if err != nil {
		t.Fatal(err)
	}
	if len(stops) != 1 || !stops[0].Clean || stops[0].RequestsCut != 3 || stops[0].RequestsCutWithSecrets != 1 || stops[0].StoppedAt.Sub(stops[0].StartedAt) != time.Hour {
		t.Fatalf("stops = %+v", stops)
	}
	if _, err := os.Stat(store.livenessPath(store.id)); !os.IsNotExist(err) {
		t.Fatal("a clean stop removes its lock file")
	}
}

func TestUncleanStopUsesTheLastCheckpoint(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	store := open(t, dir, c)
	c.at = c.at.Add(10 * time.Minute)
	if err := store.Checkpoint(5, 2); err != nil {
		t.Fatal(err)
	}
	checkpoint := c.at
	c.at = c.at.Add(time.Minute)
	crash(store)

	next := open(t, dir, c)
	defer next.Close(0, 0)
	stops, _ := next.Stops()
	if len(stops) != 1 || stops[0].Clean || stops[0].RequestsCut != 5 || stops[0].RequestsCutWithSecrets != 2 || !stops[0].StoppedAt.Equal(checkpoint) {
		t.Fatalf("stops = %+v", stops)
	}
}

func TestLiveRunsAreNotReaped(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	first := open(t, dir, c)
	second := open(t, dir, c)
	stops, _ := second.Stops()
	if len(stops) != 0 {
		t.Fatalf("a live run was recorded as stopped: %+v", stops)
	}
	first.Close(0, 0)
	second.Close(0, 0)
	stops, _ = open(t, dir, c).Stops()
	if len(stops) != 2 {
		t.Fatalf("stops = %+v", stops)
	}
}

func TestCheckpointWritesOnlyChanges(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	store := open(t, dir, c)
	defer store.Close(0, 0)
	if err := store.Checkpoint(1, 0); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, stateFile)
	before, _ := os.Stat(path)
	c.at = c.at.Add(time.Minute)
	if err := store.Checkpoint(1, 0); err != nil {
		t.Fatal(err)
	}
	after, _ := os.Stat(path)
	if !after.ModTime().Equal(before.ModTime()) || after.Size() != before.Size() {
		t.Fatal("an unchanged checkpoint must not write")
	}
}

func TestHistoryIsBoundedAndNewestFirst(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	for range KeptStops + 5 {
		store := open(t, dir, c)
		c.at = c.at.Add(time.Minute)
		store.Close(0, 0)
	}
	stops, _ := open(t, dir, c).Stops()
	if len(stops) != KeptStops {
		t.Fatalf("kept %d stops", len(stops))
	}
	for index := 1; index < len(stops); index++ {
		if stops[index].StoppedAt.After(stops[index-1].StoppedAt) {
			t.Fatal("stops must be newest first")
		}
	}
}

func TestUnreadableStateStartsAgain(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	if err := os.WriteFile(filepath.Join(dir, stateFile), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	store := open(t, dir, c)
	defer store.Close(0, 0)
	if _, err := os.Stat(filepath.Join(dir, stateFile+".unreadable")); err != nil {
		t.Fatal("the unreadable file must be kept aside")
	}
}
