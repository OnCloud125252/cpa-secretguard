package recent

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

type clock struct{ at time.Time }

func (c *clock) now() time.Time { return c.at }

func newStore(t *testing.T) (*Store, *clock) {
	t.Helper()
	c := &clock{at: time.Unix(1_800_000_000, 0)}
	store := New(c.now)
	store.SetEnabled(true)
	return store, c
}

func finding(id, value string, exposed bool) Finding {
	found := Finding{ID: "[[SECRET_" + id + "]]", Placeholder: "[[SECRET_" + id[:8] + "]]", Rule: "rule", Value: value}
	if exposed {
		found.ExposedIn = []string{"thinking"}
	}
	return found
}

func TestMask(t *testing.T) {
	cases := []struct {
		value, head, tail string
		length            int
	}{
		{"abcdefg", "", "", 7},
		{"abcdefgh", "a", "h", 8},
		{"abcdefghijklmnop", "ab", "op", 16},
		{strings.Repeat("x", 30) + "abcdefghij", "xxxx", "ghij", 40},
		{"-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----", "", "", 58},
		{"äöüäöüäöü", "ä", "ü", 9},
	}
	for _, test := range cases {
		head, tail, length := Mask(test.value)
		if head != test.head || tail != test.tail || length != test.length {
			t.Errorf("Mask(%q) = %q %q %d, want %q %q %d", test.value, head, tail, length, test.head, test.tail, test.length)
		}
		shown := len([]rune(head)) + len([]rune(tail))
		if shown*4 > length {
			t.Errorf("Mask(%q) shows %d of %d characters", test.value, shown, length)
		}
	}
}

func TestOffKeepsNothing(t *testing.T) {
	store, _ := newStore(t)
	store.SetEnabled(false)
	if store.Record([]Finding{finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue1234", false)}) {
		t.Fatal("Record must tell that a list that is off took nothing")
	}
	if items := store.Items(nil); len(items) != 0 {
		t.Fatalf("items = %d, want 0", len(items))
	}
	if summary := store.Summary(); summary.Enabled || summary.Count != 0 {
		t.Fatalf("summary = %+v", summary)
	}
}

func TestTurningOffForgetsEverything(t *testing.T) {
	store, _ := newStore(t)
	if !store.Record([]Finding{finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue1234", true)}) {
		t.Fatal("Record must tell that the list took the findings")
	}
	store.SetEnabled(false)
	store.SetEnabled(true)
	if items := store.Items(nil); len(items) != 0 {
		t.Fatalf("items = %d, want 0", len(items))
	}
}

func TestRecordMergesRepeatsAndKeepsNoValue(t *testing.T) {
	store, c := newStore(t)
	value := "ghp_" + strings.Repeat("Z", 32) + "tail"
	store.Record([]Finding{finding("AAAAAAAAAAAAAAAAAAAAAAAA", value, false)})
	first := c.at
	c.at = c.at.Add(time.Minute)
	store.Record([]Finding{finding("AAAAAAAAAAAAAAAAAAAAAAAA", value, true)})
	items := store.Items(nil)
	if len(items) != 1 {
		t.Fatalf("items = %d, want 1", len(items))
	}
	item := items[0]
	if item.Requests != 2 || !item.FirstSeen.Equal(first) || !item.LastSeen.Equal(c.at) {
		t.Fatalf("item = %+v", item)
	}
	if !item.Exposed || item.ExposedAt == nil || !item.ExposedAt.Equal(c.at) || strings.Join(item.ExposedIn, ",") != "thinking" {
		t.Fatalf("exposure = %v %v %v", item.Exposed, item.ExposedAt, item.ExposedIn)
	}
	later := finding("AAAAAAAAAAAAAAAAAAAAAAAA", value, false)
	later.ExposedIn = []string{"reasoning_content", "thinking"}
	store.Record([]Finding{later})
	if got := strings.Join(store.Items(nil)[0].ExposedIn, ","); got != "reasoning_content,thinking" {
		t.Fatalf("exposed in = %s, want both fields once", got)
	}
	if item.Head != "ghp_" || item.Tail != "tail" || item.Length != 40 {
		t.Fatalf("mask = %q %q %d", item.Head, item.Tail, item.Length)
	}
	if strings.Contains(item.Head+item.Tail, strings.Repeat("Z", 5)) {
		t.Fatal("the item holds the middle of the value")
	}
}

func TestItemsStayForTheWholeRun(t *testing.T) {
	store, c := newStore(t)
	since := c.at
	store.Record([]Finding{
		finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue1234", false),
		notReplaced("BBBBBBBBBBBBBBBBBBBBBBBB", "Tr0ub4dor-3x", "watch", ""),
	})
	c.at = c.at.Add(45 * 24 * time.Hour)
	if summary := store.Summary(); summary.Count != 2 {
		t.Fatalf("summary = %+v", summary)
	}
	if !store.Since().Equal(since) {
		t.Fatalf("since = %v, want %v", store.Since(), since)
	}
}

func TestItemsListExposedFirstThenRecent(t *testing.T) {
	store, c := newStore(t)
	store.Record([]Finding{finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue0001", false)})
	c.at = c.at.Add(time.Second)
	store.Record([]Finding{finding("BBBBBBBBBBBBBBBBBBBBBBBB", "secretvalue0002", true)})
	c.at = c.at.Add(time.Second)
	store.Record([]Finding{finding("CCCCCCCCCCCCCCCCCCCCCCCC", "secretvalue0003", false)})
	items := store.Items(nil)
	order := []string{items[0].ID[9:10], items[1].ID[9:10], items[2].ID[9:10]}
	if strings.Join(order, "") != "BCA" {
		t.Fatalf("order = %v", order)
	}
}

// ids returns count distinct item IDs with a prefix.
func ids(prefix string, count int) []string {
	result := make([]string, count)
	for index := range count {
		result[index] = fmt.Sprintf("%s%020d", prefix, index)
	}
	return result
}

func TestEachKindDropsItsOwnOldestRows(t *testing.T) {
	store, c := newStore(t)
	for _, id := range ids("EXPO", Limits.Exposed) {
		c.at = c.at.Add(time.Second)
		store.Record([]Finding{finding(id, "secretvalue0001", true)})
	}
	for _, id := range ids("REPL", Limits.Replaced+2) {
		c.at = c.at.Add(time.Second)
		store.Record([]Finding{finding(id, "secretvalue0002", false)})
	}
	// Many values that were not replaced must not push out a secret.
	for _, id := range ids("MISS", Limits.NotReplaced+30) {
		c.at = c.at.Add(time.Second)
		store.Record([]Finding{notReplaced(id, "Tr0ub4dor-3x", "watch", "")})
	}
	summary := store.Summary()
	if summary.Exposed != Limits.Exposed || summary.NotReplaced != Limits.NotReplaced || summary.Count != Limits.Exposed+Limits.Replaced+Limits.NotReplaced {
		t.Fatalf("summary = %+v", summary)
	}
	if want := (Counts{Replaced: 2, NotReplaced: 30}); summary.Dropped != want {
		t.Fatalf("dropped = %+v, want %+v", summary.Dropped, want)
	}
	kept := map[string]bool{}
	for _, item := range store.Items(nil) {
		kept[item.ID] = true
	}
	if kept["[[SECRET_"+ids("REPL", 1)[0]+"]]"] || !kept["[[SECRET_"+ids("REPL", 3)[2]+"]]"] {
		t.Fatal("the replaced secrets seen least recently must go first")
	}

	// A further secret that went upstream unchanged drops the oldest of its
	// kind only.
	c.at = c.at.Add(time.Second)
	store.Record([]Finding{finding("EXPONEWXXXXXXXXXXXXXXXXX", "secretvalue0003", true)})
	if summary := store.Summary(); summary.Dropped.Exposed != 1 || summary.Exposed != Limits.Exposed {
		t.Fatalf("summary = %+v", summary)
	}
	store.SetEnabled(false)
	store.SetEnabled(true)
	if summary := store.Summary(); summary.Dropped != (Counts{}) {
		t.Fatalf("turning the list off resets the counts: %+v", summary)
	}
}

func TestForget(t *testing.T) {
	store, _ := newStore(t)
	store.Record([]Finding{
		finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue1234", true),
		finding("BBBBBBBBBBBBBBBBBBBBBBBB", "secretvalue5678", false),
	})
	if !store.Forget("[[SECRET_AAAAAAAAAAAAAAAAAAAAAAAA]]") || store.Forget("[[SECRET_AAAAAAAAAAAAAAAAAAAAAAAA]]") {
		t.Fatal("Forget did not remove the item exactly once")
	}
	if summary := store.Summary(); summary.Count != 1 || summary.Exposed != 0 {
		t.Fatalf("summary = %+v", summary)
	}
	store.ForgetAll()
	if summary := store.Summary(); !summary.Enabled || summary.Count != 0 {
		t.Fatalf("summary = %+v", summary)
	}
}

func TestWindowMatchesTheSeenTimes(t *testing.T) {
	store, c := newStore(t)
	c.at = time.Unix(1_800_000_000, 0).Truncate(time.Hour).Add(10*time.Minute + 10*time.Second)
	start := c.at.Unix() / 60 * 60
	value := finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue1234", false)
	store.Record([]Finding{value})
	c.at = c.at.Add(5 * time.Minute)
	store.Record([]Finding{value})
	inWindow := func(from, to int64) bool {
		return store.Items(&Window{From: from, To: to})[0].InWindow
	}
	for _, test := range []struct {
		from, to int64
		want     bool
	}{
		{start, start + 60, true},
		{start + 60, start + 300, false},
		{start + 300, start + 360, true},
		{start - 600, start + 600, true},
		{start + 360, start + 3600, false},
	} {
		if got := inWindow(test.from, test.to); got != test.want {
			t.Errorf("window %d to %d: %v, want %v", test.from-start, test.to-start, got, test.want)
		}
	}
	if store.Items(nil)[0].InWindow {
		t.Fatal("without a window, no item is in it")
	}

	// After 48 hours, only the hour is known: a minute without a request of
	// that hour matches too.
	c.at = c.at.Add(49 * time.Hour)
	if !inWindow(start+60, start+120) {
		t.Fatal("after 48 hours, a window in the hour of a request must match")
	}
	if inWindow(start+3600, start+7200) {
		t.Fatal("an hour without a request must not match")
	}
	// After 30 days, nothing is known.
	c.at = c.at.Add(30 * 24 * time.Hour)
	if inWindow(start-3600, start+7200) {
		t.Fatal("seen times older than 30 days must go")
	}
}

func TestBitRingClearsWhatItPasses(t *testing.T) {
	ring := newBitRing(10)
	ring.mark(3)
	ring.mark(5)
	if !ring.any(3, 3, 5) || ring.any(4, 4, 5) || !ring.any(0, 9, 5) {
		t.Fatal("marks are wrong")
	}
	// Unit 13 reuses the slot of 3, and 14 is past: the old marks go.
	ring.mark(14)
	if ring.any(3, 3, 14) || !ring.any(5, 5, 14) || !ring.any(14, 14, 14) || ring.any(13, 13, 14) {
		t.Fatal("old marks must not come back in a reused slot")
	}
	// A jump of more than the length clears all.
	ring.mark(100)
	if ring.any(0, 99, 100) {
		t.Fatal("a long jump must clear every mark")
	}
	// A unit older than the ring holds is not marked.
	ring.mark(80)
	if ring.any(80, 80, 100) {
		t.Fatal("a unit older than the ring must not be marked")
	}
}

func notReplaced(id, value, reason, context string) Finding {
	found := finding(id, value, false)
	found.Placeholder, found.NotReplaced, found.Context = "", reason, context
	return found
}

func TestNotReplacedValues(t *testing.T) {
	store, _ := newStore(t)
	store.Record([]Finding{
		notReplaced("AAAAAAAAAAAAAAAAAAAAAAAA", "Tr0ub4dor-3x", "watch", "DB_PASSWORD"),
		finding("BBBBBBBBBBBBBBBBBBBBBBBB", "secretvalue5678", false),
	})
	items := map[string]Item{}
	for _, item := range store.Items(nil) {
		items[item.ID[9:10]] = item
	}
	if got := items["A"]; got.NotReplaced != "watch" || got.Context != "DB_PASSWORD" || got.Placeholder != "" {
		t.Fatalf("item = %+v", got)
	}
	if summary := store.Summary(); summary.NotReplaced != 1 || summary.Count != 2 {
		t.Fatalf("summary = %+v", summary)
	}

	// A new setting replaces the value: the row turns into a replaced secret
	// and keeps its key name.
	replaced := finding("AAAAAAAAAAAAAAAAAAAAAAAA", "Tr0ub4dor-3x", false)
	store.Record([]Finding{replaced})
	for _, got := range store.Items(nil) {
		if got.ID == replaced.ID && (got.NotReplaced != "" || got.Placeholder == "" || got.Context != "DB_PASSWORD") {
			t.Fatalf("item = %+v", got)
		}
	}
}

func TestDismissSkipsTheValue(t *testing.T) {
	store, _ := newStore(t)
	value := notReplaced("AAAAAAAAAAAAAAAAAAAAAAAA", "Tr0ub4dor-3x", "watch", "")
	store.Record([]Finding{value, finding("BBBBBBBBBBBBBBBBBBBBBBBB", "secretvalue5678", false)})
	if store.Dismiss("[[SECRET_BBBBBBBBBBBBBBBBBBBBBBBB]]") {
		t.Fatal("a replaced secret cannot be dismissed")
	}
	if !store.Dismiss(value.ID) {
		t.Fatal("dismiss failed")
	}
	if store.Record([]Finding{value}) {
		t.Fatal("Record must tell that it added nothing when it skipped every value")
	}
	if summary := store.Summary(); summary.Count != 1 || summary.NotReplaced != 0 {
		t.Fatalf("a dismissed value came back: %+v", summary)
	}
	store.SetEnabled(false)
	store.SetEnabled(true)
	store.Record([]Finding{value})
	if store.Summary().NotReplaced != 1 {
		t.Fatal("turning the list off forgets the dismissed values")
	}
}
