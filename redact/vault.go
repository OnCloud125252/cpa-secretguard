package redact

import (
	"sort"
	"sync"

	ahocorasick "github.com/BobuSumisu/aho-corasick"
	lru "github.com/hashicorp/golang-lru/v2"
)

// vault keeps the values seen per scope, so that a placeholder can be restored
// and a value detected in one request is also replaced in later requests where
// the detectors would not find it, for example a key that the client echoes
// back in plain text.
type vault struct {
	key       []byte
	maxValues int
	scopes    *lru.Cache[string, *scopeVault]
}

type scopeVault struct {
	mu      sync.Mutex
	values  *lru.Cache[string, string] // value -> placeholder
	tokens  map[string]string          // placeholder -> value
	version uint64
	matcher *matcher
}

func newVault(key []byte, maxScopes, maxValues int) (*vault, error) {
	scopes, err := lru.New[string, *scopeVault](maxScopes)
	if err != nil {
		return nil, err
	}
	return &vault{key: key, maxValues: maxValues, scopes: scopes}, nil
}

func (v *vault) scope(name string) *scopeVault {
	if existing, ok := v.scopes.Get(name); ok {
		return existing
	}
	created := &scopeVault{tokens: map[string]string{}}
	values, _ := lru.NewWithEvict[string, string](v.maxValues, func(_ string, placeholder string) {
		// Runs inside values.Add, which the caller runs with created.mu held.
		delete(created.tokens, placeholder)
		created.version++
	})
	created.values = values
	if previous, ok, _ := v.scopes.PeekOrAdd(name, created); ok {
		return previous
	}
	return created
}

// add stores values and returns a matcher that contains all of them.
func (s *scopeVault) add(key []byte, scope string, values []string) (*matcher, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, value := range values {
		if _, ok := s.values.Get(value); ok {
			continue
		}
		placeholder := placeholderFor(key, scope, value)
		s.values.Add(value, placeholder)
		s.tokens[placeholder] = value
		s.version++
	}
	for _, value := range values {
		if !s.values.Contains(value) {
			return nil, false
		}
	}
	if s.matcher == nil || s.matcher.version != s.version {
		s.matcher = newMatcher(s.values, s.version)
	}
	return s.matcher, true
}

func (s *scopeVault) lookup(placeholder string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	value, ok := s.tokens[placeholder]
	if ok {
		s.values.Get(value)
	}
	return value, ok
}

// matcher finds all stored values in a text in one pass.
type matcher struct {
	version      uint64
	trie         *ahocorasick.Trie
	values       []string
	placeholders []string
}

func newMatcher(values *lru.Cache[string, string], version uint64) *matcher {
	keys := values.Keys()
	sort.Strings(keys)
	placeholders := make([]string, len(keys))
	for i, key := range keys {
		placeholders[i], _ = values.Peek(key)
	}
	return &matcher{
		version:      version,
		trie:         ahocorasick.NewTrieBuilder().AddStrings(keys).Build(),
		values:       keys,
		placeholders: placeholders,
	}
}

// replace swaps every stored value in text for its placeholder. Where matches
// overlap, the leftmost match wins, then the longest.
func (m *matcher) replace(text string) (string, int) {
	if len(m.values) == 0 {
		return text, 0
	}
	type span struct{ start, end, index int }
	var spans []span
	m.trie.Walk([]byte(text), func(end, length, pattern int64) bool {
		start := int(end - length + 1)
		spans = append(spans, span{start: start, end: start + int(length), index: int(pattern)})
		return true
	})
	if len(spans) == 0 {
		return text, 0
	}
	sort.Slice(spans, func(i, j int) bool {
		if spans[i].start != spans[j].start {
			return spans[i].start < spans[j].start
		}
		return spans[i].end > spans[j].end
	})
	out := make([]byte, 0, len(text))
	cursor, count := 0, 0
	for _, item := range spans {
		if item.start < cursor {
			continue
		}
		out = append(out, text[cursor:item.start]...)
		out = append(out, m.placeholders[item.index]...)
		cursor = item.end
		count++
	}
	out = append(out, text[cursor:]...)
	return string(out), count
}
