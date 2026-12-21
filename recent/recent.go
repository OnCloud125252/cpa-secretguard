// Package recent keeps a list of the secrets that the plugin replaced, for the
// status page. It is off unless the settings turn it on. It keeps the first
// and last characters of each value, never the whole value, and only in
// memory, for as long as the list is on in this run.
package recent

import (
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Counts holds a number for each kind of row: a secret that went upstream
// unchanged, a replaced secret, and a value that no rule replaced.
type Counts struct {
	Exposed     int `json:"exposed"`
	Replaced    int `json:"replaced"`
	NotReplaced int `json:"not_replaced"`
}

// Limits are the largest number of rows of each kind. When a kind is full,
// its row seen least recently goes. Each kind drops only its own rows, so
// values that no rule replaced, which are often not secret, never push out a
// secret, and secrets never crowd out those values. A secret that went
// upstream unchanged has the most room, so the person who must rotate it sees
// it.
var Limits = Counts{Exposed: 100, Replaced: 300, NotReplaced: 100}

const (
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
// and went upstream unchanged. InWindow tells that a request held the value
// in the time that Items was asked for, so the page can match a time of its
// charts.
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
	InWindow    bool       `json:"in_window"`
	seen        *seen
	// NotReplaced and Context come from the last request that held the
	// value, see Finding.
	NotReplaced string `json:"not_replaced"`
	Context     string `json:"context"`
}

// Summary counts the list without its items. Dropped counts the rows of each
// kind that a full kind dropped since the list started.
type Summary struct {
	Enabled     bool   `json:"enabled"`
	Count       int    `json:"count"`
	Exposed     int    `json:"exposed"`
	NotReplaced int    `json:"not_replaced"`
	Dropped     Counts `json:"dropped"`
}

// maxDismissed bounds the values that a person marked as not secret. Past it,
// the oldest marks are forgotten and their values can come back.
const maxDismissed = 1000

// Store is safe for concurrent use.
type Store struct {
	mu      sync.Mutex
	now     func() time.Time
	enabled bool
	// since is when the list started: the time it was turned on.
	since   time.Time
	items   map[string]*Item
	dropped Counts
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
	if enabled && !s.enabled {
		s.since = s.now()
	}
	s.enabled = enabled
	if !enabled {
		clear(s.items)
		s.dismissed = nil
		s.dropped = Counts{}
		s.since = time.Time{}
	}
}

// Since returns when the list started, or the zero time while it is off.
func (s *Store) Since() time.Time {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.since
}

// Record adds the secrets of one request, and tells whether it added one or
// more. It does nothing while the list is off, and skips the values that a
// person marked as not secret.
func (s *Store) Record(findings []Finding) bool {
	if len(findings) == 0 {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.enabled {
		return false
	}
	now := s.now()
	took := false
	for _, found := range findings {
		if found.NotReplaced != "" && slices.Contains(s.dismissed, found.ID) {
			continue
		}
		took = true
		item := s.items[found.ID]
		if item == nil {
			head, tail, length := Mask(found.Value)
			item = &Item{ID: found.ID, Rule: found.Rule, Head: head, Tail: tail, Length: length, FirstSeen: now, ExposedIn: []string{}, seen: newSeen()}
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
		item.seen.mark(now)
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
	s.limit()
	return took
}

// Window is a time of the charts: from, and before to, in Unix seconds.
type Window struct {
	From, To int64
}

// Items returns a copy of the list: secrets that went upstream unchanged
// first, then the most recent. With a window, InWindow tells which items a
// request held in it.
func (s *Store) Items(window *Window) []Item {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	items := make([]Item, 0, len(s.items))
	for _, item := range s.items {
		copied := *item
		copied.ExposedIn = slices.Clone(item.ExposedIn)
		copied.seen = nil
		copied.InWindow = window != nil && item.seen.in(window.From, window.To, now)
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
	summary := Summary{Enabled: s.enabled, Count: len(s.items), Dropped: s.dropped}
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

// Dismissed tells whether a person marked the value of an ID as not secret.
func (s *Store) Dismissed(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Contains(s.dismissed, id)
}

// ForgetAll removes every item. The list stays on.
func (s *Store) ForgetAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	clear(s.items)
}

// kind is the kind of a row, which sets its limit.
type kind int

const (
	kindExposed kind = iota
	kindReplaced
	kindNotReplaced
)

var kinds = []kind{kindExposed, kindReplaced, kindNotReplaced}

// kindOf returns the kind of an item. A secret that went upstream unchanged
// keeps that kind, whatever its last request found.
func kindOf(item *Item) kind {
	switch {
	case item.Exposed:
		return kindExposed
	case item.NotReplaced != "":
		return kindNotReplaced
	default:
		return kindReplaced
	}
}

// of returns the number of a kind in counts.
func (counts *Counts) of(of kind) *int {
	switch of {
	case kindExposed:
		return &counts.Exposed
	case kindNotReplaced:
		return &counts.NotReplaced
	default:
		return &counts.Replaced
	}
}

// limit drops the rows seen least recently of each kind above its limit, and
// counts them. The caller holds mu.
func (s *Store) limit() {
	var counts Counts
	for _, item := range s.items {
		*counts.of(kindOf(item))++
	}
	for _, each := range kinds {
		for *counts.of(each) > *Limits.of(each) {
			var oldest *Item
			for _, item := range s.items {
				if kindOf(item) != each {
					continue
				}
				if oldest == nil || item.LastSeen.Before(oldest.LastSeen) || item.LastSeen.Equal(oldest.LastSeen) && item.ID < oldest.ID {
					oldest = item
				}
			}
			delete(s.items, oldest.ID)
			*counts.of(each)--
			*s.dropped.of(each)++
		}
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
