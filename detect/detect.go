// Package detect finds sensitive values in text.
//
// Each Detector reports exact substrings of the text it scanned. The Set combines
// detectors and applies the shared filters, so a new kind of detector (for example
// personal data) only has to implement Detector.
package detect

import (
	"regexp"
	"sort"
	"strings"
)

// Finding is one sensitive value. Value is an exact substring of the scanned text.
type Finding struct {
	Rule  string
	Value string
}

// Detector reports sensitive values in text. Implementations must be safe for
// concurrent use and deterministic: the same text must give the same findings.
type Detector interface {
	Detect(text string) []Finding
}

// Set runs several detectors and filters their findings.
type Set struct {
	detectors []Detector
	minLength int
	allow     []*regexp.Regexp
	allowText []string
	skip      *regexp.Regexp
}

// SetOptions configures a Set.
type SetOptions struct {
	// MinLength drops shorter values. Short values cause many false replacements
	// when a value is replaced everywhere it occurs.
	MinLength int
	// Allow drops values that fully match one of these regular expressions.
	Allow []string
	// Skip drops values that occur only inside matches of this expression. It keeps
	// already redacted placeholders from being detected again.
	Skip *regexp.Regexp
}

// NewSet returns a Set that runs detectors in order.
func NewSet(options SetOptions, detectors ...Detector) (*Set, error) {
	allow := make([]*regexp.Regexp, 0, len(options.Allow))
	for _, pattern := range options.Allow {
		compiled, err := regexp.Compile(`^(?:` + pattern + `)$`)
		if err != nil {
			return nil, err
		}
		allow = append(allow, compiled)
	}
	return &Set{detectors: detectors, minLength: options.MinLength, allow: allow, allowText: options.Allow, skip: options.Skip}, nil
}

// MinLength returns the shortest value the set reports.
func (s *Set) MinLength() int {
	return s.minLength
}

// Reasons why a value that a rule found is not replaced.
const (
	// MissAllowed: an allow pattern fully matches the value.
	MissAllowed = "allowed"
	// MissTooShort: the value is shorter than the shortest secret.
	MissTooShort = "too_short"
	// MissRuleOff: a rule that the settings turn off found the value.
	MissRuleOff = "rule_off"
	// MissWatch: only a watch rule found the value.
	MissWatch = "watch"
)

// Miss is a value that a rule found but that is not replaced. Detail names
// the allow pattern for MissAllowed.
type Miss struct {
	Finding
	Reason string
	Detail string
}

// Detect returns the distinct findings in text, sorted by value.
func (s *Set) Detect(text string) []Finding {
	if len(text) < s.minLength {
		return nil
	}
	found, _ := s.inspect(text, false)
	return found
}

// Inspect returns the findings of Detect, and the values that the allow list
// or the length limit dropped, sorted by value. A value in both lists is only
// a finding.
func (s *Set) Inspect(text string) ([]Finding, []Miss) {
	return s.inspect(text, true)
}

func (s *Set) inspect(text string, withMisses bool) ([]Finding, []Miss) {
	var skipSpans [][]int
	if s.skip != nil {
		skipSpans = s.skip.FindAllStringIndex(text, -1)
	}
	byValue := map[string]string{}
	missed := map[string]Miss{}
	for _, detector := range s.detectors {
		for _, finding := range detector.Detect(text) {
			reason, detail, ok := s.check(text, finding.Value, skipSpans)
			if !ok {
				continue
			}
			if reason != "" {
				if withMisses {
					if existing, ok := missed[finding.Value]; !ok || finding.Rule < existing.Rule {
						missed[finding.Value] = Miss{Finding: finding, Reason: reason, Detail: detail}
					}
				}
				continue
			}
			// Several rules can report one value. Keep the smallest rule ID so
			// the result does not depend on detector or map order.
			if existing, ok := byValue[finding.Value]; !ok || finding.Rule < existing {
				byValue[finding.Value] = finding.Rule
			}
		}
	}
	var findings []Finding
	for value, rule := range byValue {
		findings = append(findings, Finding{Rule: rule, Value: value})
	}
	sort.Slice(findings, func(i, j int) bool { return findings[i].Value < findings[j].Value })
	var misses []Miss
	for value, miss := range missed {
		if _, ok := byValue[value]; !ok {
			misses = append(misses, miss)
		}
	}
	sort.Slice(misses, func(i, j int) bool { return misses[i].Value < misses[j].Value })
	return findings, misses
}

// check tells whether a value counts: ok is false for a value that is not a
// value at all, such as one inside a placeholder. A value that counts but is
// not replaced gets a reason.
func (s *Set) check(text, value string, skipSpans [][]int) (reason, detail string, ok bool) {
	if value == "" || strings.TrimSpace(value) != value || !s.outsideSkip(text, value, skipSpans) {
		return "", "", false
	}
	for index, allow := range s.allow {
		if allow.MatchString(value) {
			return MissAllowed, s.allowText[index], true
		}
	}
	if len(value) < s.minLength {
		return MissTooShort, "", true
	}
	return "", "", true
}

func (s *Set) outsideSkip(text, value string, skipSpans [][]int) bool {
	if len(skipSpans) == 0 {
		return true
	}
	for offset := 0; ; {
		index := strings.Index(text[offset:], value)
		if index < 0 {
			return false
		}
		start := offset + index
		end := start + len(value)
		if !insideAny(start, end, skipSpans) {
			return true
		}
		offset = start + 1
	}
}

func insideAny(start, end int, spans [][]int) bool {
	for _, span := range spans {
		if start < span[1] && span[0] < end {
			return true
		}
	}
	return false
}
