// Package recent keeps a short list of the secrets that the plugin replaced,
// for the status page. It is off unless the settings turn it on. It keeps the
// first and last characters of each value, never the whole value, and only in
// memory.
package recent

import (
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	// Capacity is the largest number of secrets in the list.
	Capacity = 100
	// IdleTime is how long a secret stays in the list after the last request
	// that held it. A secret that went upstream unchanged stays until someone
	// forgets it, so the person who must rotate it sees it.
	IdleTime = time.Hour
	// maxShown is the largest number of characters shown at each end.
	maxShown = 4
	// shownShare: each end shows at most 1 of this many characters, so the
	// list shows at most a quarter of a value.
	shownShare = 8
)

// Finding is one secret of one request. ExposedIn lists the opaque fields
// that held it and went upstream unchanged. NotReplaced is empty for a
// replaced secret, or tells why a rule found the value but no rule replaced
// it, as detect.Miss reasons do. Context is the key name before the value.
type Finding struct {
	ID          string
	Placeholder string
	Rule        string
	Value       string
	ExposedIn   []string
	NotReplaced string
	Context     string
}

// Item is one secret in the list. ID is the long placeholder, which names the
// value of one caller. Placeholder is the one that went upstream last.
// ExposedIn lists every opaque field, such as thinking, that held the value
// and went upstream unchanged. SeenMinutes holds the start, in Unix seconds,
// of each minute in the last IdleTime in which a request held the value, so
// the page can match a minute of its charts.
type Item struct {
	ID          string     `json:"id"`
	Placeholder string     `json:"placeholder"`
	Rule        string     `json:"rule"`
	Head        string     `json:"head"`
	Tail        string     `json:"tail"`
	Length      int        `json:"length"`
	Requests    uint64     `json:"requests"`
	FirstSeen   time.Time  `json:"first_seen"`
	LastSeen    time.Time  `json:"last_seen"`
	Exposed     bool       `json:"exposed"`
	ExposedAt   *time.Time `json:"exposed_at"`
	ExposedIn   []string   `json:"exposed_in"`
	SeenMinutes []int64    `json:"seen_minutes"`
	// NotReplaced and Context come from the last request that held the
	// value, see Finding.
	NotReplaced string `json:"not_replaced"`
	Context     string `json:"context"`
}

// Summary counts the list without its items.
type Summary struct {
	Enabled     bool `json:"enabled"`
	Count       int  `json:"count"`
	Exposed     int  `json:"exposed"`
	NotReplaced int  `json:"not_replaced"`
}

// maxDismissed bounds the values that a person marked as not secret. Past it,
// the oldest marks are forgotten and their values can come back.
const maxDismissed = 1000

// Store is safe for concurrent use.
type Store struct {
	mu      sync.Mutex
	now     func() time.Time
	enabled bool
	items   map[string]*Item
	// dismissed holds the IDs of values that a person marked as not secret,
	// oldest first. Their next findings that are not replaced are skipped.
	dismissed []string
}

// New returns a Store that is off.
func New(now func() time.Time) *Store {
	return &Store{now: now, items: map[string]*Item{}}
}

// SetEnabled turns the list on or off. Off forgets every item, and every
// value marked as not secret, at once.
func (s *Store) SetEnabled(enabled bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.enabled = enabled
	if !enabled {
		clear(s.items)
		s.dismissed = nil
	}
}

// Record adds the secrets of one request. It does nothing while the list is
// off.
func (s *Store) Record(findings []Finding) {
	if len(findings) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.enabled {
		return
	}
	now := s.now()
	s.expire(now)
	for _, found := range findings {
		if found.NotReplaced != "" && slices.Contains(s.dismissed, found.ID) {
			continue
		}
		item := s.items[found.ID]
		if item == nil {
			if len(s.items) >= Capacity {
				s.evict()
			}
			head, tail, length := Mask(found.Value)
			item = &Item{ID: found.ID, Rule: found.Rule, Head: head, Tail: tail, Length: length, FirstSeen: now, ExposedIn: []string{}, SeenMinutes: []int64{}}
			s.items[found.ID] = item
		}
		if found.Placeholder != "" {
			item.Placeholder = found.Placeholder
		}
		item.Rule = found.Rule
		item.NotReplaced = found.NotReplaced
		if found.Context != "" {
			item.Context = found.Context
		}
		item.Requests++
		item.LastSeen = now
		if minute := minuteStart(now); len(item.SeenMinutes) == 0 || item.SeenMinutes[len(item.SeenMinutes)-1] != minute {
			item.SeenMinutes = append(item.SeenMinutes, minute)
		}
		if len(found.ExposedIn) > 0 && !item.Exposed {
			exposedAt := now
			item.Exposed, item.ExposedAt = true, &exposedAt
		}
		for _, field := range found.ExposedIn {
			if !slices.Contains(item.ExposedIn, field) {
				item.ExposedIn = append(item.ExposedIn, field)
			}
		}
		slices.Sort(item.ExposedIn)
	}
}

// Items returns a copy of the list: secrets that went upstream unchanged
// first, then the most recent.
func (s *Store) Items() []Item {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.expire(s.now())
	items := make([]Item, 0, len(s.items))
	for _, item := range s.items {
		copied := *item
		copied.ExposedIn = slices.Clone(item.ExposedIn)
		copied.SeenMinutes = slices.Clone(item.SeenMinutes)
		items = append(items, copied)
	}
	slices.SortFunc(items, func(left, right Item) int {
		if left.Exposed != right.Exposed {
			if left.Exposed {
				return -1
			}
			return 1
		}
		if order := right.LastSeen.Compare(left.LastSeen); order != 0 {
			return order
		}
		return strings.Compare(left.ID, right.ID)
	})
	return items
}

// Summary counts the list.
func (s *Store) Summary() Summary {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.expire(s.now())
	summary := Summary{Enabled: s.enabled, Count: len(s.items)}
	for _, item := range s.items {
		if item.Exposed {
			summary.Exposed++
		}
		if item.NotReplaced != "" {
			summary.NotReplaced++
		}
	}
	return summary
}

// Enabled tells whether the list is on.
func (s *Store) Enabled() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.enabled
}

// Forget removes one item. It returns false when the list has no such item.
func (s *Store) Forget(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.items[id]; !ok {
		return false
	}
	delete(s.items, id)
	return true
}

// Dismiss removes a value that a rule did not replace, and skips it from now
// on, for a value that is not a secret. It keeps only the ID, a keyed hash of
// the value. It returns false when the list has no such value that was not
// replaced.
func (s *Store) Dismiss(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	item, ok := s.items[id]
	if !ok || item.NotReplaced == "" {
		return false
	}
	delete(s.items, id)
	if len(s.dismissed) >= maxDismissed {
		s.dismissed = slices.Delete(s.dismissed, 0, len(s.dismissed)-maxDismissed+1)
	}
	s.dismissed = append(s.dismissed, id)
	return true
}

// ForgetAll removes every item. The list stays on.
func (s *Store) ForgetAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	clear(s.items)
}

// expire drops items that no request held for IdleTime, except the exposed
// ones, and the minutes older than IdleTime. The caller holds mu.
func (s *Store) expire(now time.Time) {
	oldest := minuteStart(now.Add(-IdleTime))
	for id, item := range s.items {
		if !item.Exposed && now.Sub(item.LastSeen) > IdleTime {
			delete(s.items, id)
			continue
		}
		kept := 0
		for kept < len(item.SeenMinutes) && item.SeenMinutes[kept] < oldest {
			kept++
		}
		item.SeenMinutes = item.SeenMinutes[kept:]
	}
}

// minuteStart returns the start of the minute of at, in Unix seconds, as the
// minute history of the metrics package counts it.
func minuteStart(at time.Time) int64 {
	return at.Unix() / 60 * 60
}

// evict drops the item seen least recently, of the kind that matters least:
// a value that was not replaced, which is often not a secret, then a replaced
// secret, then a secret that went upstream unchanged. The caller holds mu.
func (s *Store) evict() {
	var oldest *Item
	for _, item := range s.items {
		switch {
		case oldest == nil,
			keepRank(item) < keepRank(oldest),
			keepRank(item) == keepRank(oldest) && item.LastSeen.Before(oldest.LastSeen):
			oldest = item
		}
	}
	if oldest != nil {
		delete(s.items, oldest.ID)
	}
}

func keepRank(item *Item) int {
	switch {
	case item.Exposed:
		return 2
	case item.NotReplaced != "":
		return 0
	default:
		return 1
	}
}

// Mask returns the characters that the list shows at each end of a value,
// and its length in characters. Each end shows at most 4 characters and at
// most an eighth of the value, so a value of 8 characters shows 1 at each end
// and a shorter one shows none. A PEM block, such as a private key, shows
// none: its ends are the fixed PEM lines. The value tells, not the rule,
// because any ruleset can have a private key rule.
func Mask(value string) (head, tail string, length int) {
	length = utf8.RuneCountInString(value)
	if strings.HasPrefix(value, "-----BEGIN") {
		return "", "", length
	}
	shown := min(maxShown, length/shownShare)
	if shown == 0 {
		return "", "", length
	}
	runes := []rune(value)
	// New strings from the runes: a substring of value would keep the whole
	// secret in memory for as long as the item lives.
	return string(runes[:shown]), string(runes[length-shown:]), length
}
