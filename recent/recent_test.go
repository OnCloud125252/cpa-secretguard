package recent

import (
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
		value, rule, head, tail string
		length                  int
	}{
		{"abcdefg", "rule", "", "", 7},
		{"abcdefgh", "rule", "a", "h", 8},
		{"abcdefghijklmnop", "rule", "ab", "op", 16},
		{strings.Repeat("x", 30) + "abcdefghij", "rule", "xxxx", "ghij", 40},
		{"-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----", "private-key", "", "", 58},
		{"äöüäöüäöü", "rule", "ä", "ü", 9},
	}
	for _, test := range cases {
		head, tail, length := Mask(test.value, test.rule)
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
	store.Record([]Finding{finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue1234", false)})
	if items := store.Items(); len(items) != 0 {
		t.Fatalf("items = %d, want 0", len(items))
	}
	if summary := store.Summary(); summary.Enabled || summary.Count != 0 {
		t.Fatalf("summary = %+v", summary)
	}
}

func TestTurningOffForgetsEverything(t *testing.T) {
	store, _ := newStore(t)
	store.Record([]Finding{finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue1234", true)})
	store.SetEnabled(false)
	store.SetEnabled(true)
	if items := store.Items(); len(items) != 0 {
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
	items := store.Items()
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
	if got := strings.Join(store.Items()[0].ExposedIn, ","); got != "reasoning_content,thinking" {
		t.Fatalf("exposed in = %s, want both fields once", got)
	}
	if item.Head != "ghp_" || item.Tail != "tail" || item.Length != 40 {
		t.Fatalf("mask = %q %q %d", item.Head, item.Tail, item.Length)
	}
	if strings.Contains(item.Head+item.Tail, strings.Repeat("Z", 5)) {
		t.Fatal("the item holds the middle of the value")
	}
}

func TestIdleItemsExpireExceptExposed(t *testing.T) {
	store, c := newStore(t)
	store.Record([]Finding{
		finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue1234", false),
		finding("BBBBBBBBBBBBBBBBBBBBBBBB", "secretvalue5678", true),
	})
	c.at = c.at.Add(IdleTime + time.Second)
	items := store.Items()
	if len(items) != 1 || items[0].ID != "[[SECRET_BBBBBBBBBBBBBBBBBBBBBBBB]]" {
		t.Fatalf("items = %+v", items)
	}
	if summary := store.Summary(); summary.Count != 1 || summary.Exposed != 1 {
		t.Fatalf("summary = %+v", summary)
	}
}

func TestItemsListExposedFirstThenRecent(t *testing.T) {
	store, c := newStore(t)
	store.Record([]Finding{finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue0001", false)})
	c.at = c.at.Add(time.Second)
	store.Record([]Finding{finding("BBBBBBBBBBBBBBBBBBBBBBBB", "secretvalue0002", true)})
	c.at = c.at.Add(time.Second)
	store.Record([]Finding{finding("CCCCCCCCCCCCCCCCCCCCCCCC", "secretvalue0003", false)})
	items := store.Items()
	order := []string{items[0].ID[9:10], items[1].ID[9:10], items[2].ID[9:10]}
	if strings.Join(order, "") != "BCA" {
		t.Fatalf("order = %v", order)
	}
}

func TestCapacityEvictsTheOldestUnexposedItem(t *testing.T) {
	store, c := newStore(t)
	store.Record([]Finding{finding("EXPOSEDXXXXXXXXXXXXXXXXX", "secretvalue0000", true)})
	for index := range Capacity {
		c.at = c.at.Add(time.Second)
		id := strings.Repeat(string(rune('A'+index%26)), 8) + strings.Repeat("Q", 12) + string(rune('A'+index/26)) + "XYZ"
		store.Record([]Finding{finding(id, "secretvalue0001", false)})
	}
	items := store.Items()
	if len(items) != Capacity {
		t.Fatalf("items = %d, want %d", len(items), Capacity)
	}
	if !items[0].Exposed {
		t.Fatal("the exposed item was evicted")
	}
	oldest := "[[SECRET_" + strings.Repeat("A", 8) + strings.Repeat("Q", 12) + "AXYZ]]"
	for _, item := range items {
		if item.ID == oldest {
			t.Fatal("the oldest unexposed item is still in the list")
		}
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

func TestSeenMinutesKeepTheLastHour(t *testing.T) {
	store, c := newStore(t)
	c.at = time.Unix(1_800_000_000, 0).Truncate(time.Minute).Add(10 * time.Second)
	start := c.at.Unix() / 60 * 60
	value := finding("AAAAAAAAAAAAAAAAAAAAAAAA", "secretvalue1234", true)
	store.Record([]Finding{value})
	c.at = c.at.Add(30 * time.Second)
	store.Record([]Finding{value})
	c.at = c.at.Add(time.Minute)
	store.Record([]Finding{value})
	if got := store.Items()[0].SeenMinutes; len(got) != 2 || got[0] != start || got[1] != start+60 {
		t.Fatalf("seen minutes = %v, want %d and %d", got, start, start+60)
	}
	c.at = c.at.Add(IdleTime)
	if got := store.Items()[0].SeenMinutes; len(got) != 1 || got[0] != start+60 {
		t.Fatalf("after an hour, seen minutes = %v, want only %d", got, start+60)
	}
	c.at = c.at.Add(2 * time.Minute)
	if got := store.Items()[0].SeenMinutes; len(got) != 0 {
		t.Fatalf("the exposed item keeps old minutes: %v", got)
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
	for _, item := range store.Items() {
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
	for _, got := range store.Items() {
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
	store.Record([]Finding{value})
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

func TestEvictionDropsNotReplacedFirst(t *testing.T) {
	store, c := newStore(t)
	store.Record([]Finding{finding("REPLACEDXXXXXXXXXXXXXXXX", "secretvalue0000", false)})
	for index := range Capacity {
		c.at = c.at.Add(time.Second)
		id := strings.Repeat(string(rune('A'+index%26)), 8) + strings.Repeat("Q", 12) + string(rune('A'+index/26)) + "XYZ"
		store.Record([]Finding{notReplaced(id, "Tr0ub4dor-3x", "watch", "")})
	}
	for _, item := range store.Items() {
		if item.ID == "[[SECRET_REPLACEDXXXXXXXXXXXXXXXX]]" {
			return
		}
	}
	t.Fatal("the oldest replaced secret was evicted before values that were not replaced")
}
