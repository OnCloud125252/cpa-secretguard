// Package detect finds sensitive values in text.
//
// The rules come in rulesets, gitleaks configurations in TOML, and in extra
// rules. An Engine compiles the rules of each section, replace, allow, and
// watch, into one detector. A Set filters the findings of a detector, so a new
// kind of detector (for example personal data) only has to implement Detector.
// A Set also scans each text without its escapes and percent-encoding, see
// views.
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

// Set runs a detector and filters its findings.
type Set struct {
	detector  Detector
	allow     Detector
	minLength int
	skip      *regexp.Regexp
}

// MinLength returns the shortest value the set reports.
func (s *Set) MinLength() int {
	return s.minLength
}

// Reasons why a value that a rule found is not replaced.
const (
	// MissAllowed: an allow rule matches the whole value.
	MissAllowed = "allowed"
	// MissTooShort: the value is shorter than the shortest secret.
	MissTooShort = "too_short"
	// MissRuleOff: a rule that the settings turn off found the value.
	MissRuleOff = "rule_off"
	// MissWatch: only a watch rule found the value.
	MissWatch = "watch"
)

// Miss is a value that a rule found but that is not replaced. Detail is the
// key of the allow rule for MissAllowed.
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

// Inspect returns the findings of Detect, and the values that the allow rules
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
	texts := views(text)
	allowed := s.allowed(texts)
	byValue := map[string]string{}
	missed := map[string]Miss{}
	var detected []Finding
	for _, view := range texts {
		detected = append(detected, s.detector.Detect(view)...)
	}
	for _, finding := range detected {
		reason, detail, ok := s.check(text, finding.Value, skipSpans, allowed)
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
		// Several rules can report one value. Keep the smallest rule key so
		// the result does not depend on the order of the rules.
		if existing, ok := byValue[finding.Value]; !ok || finding.Rule < existing {
			byValue[finding.Value] = finding.Rule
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

// allowed returns a function that names the allow rule whose match covers a
// value. The allow rules run once on each view of a text, and only when there
// is a value to check.
func (s *Set) allowed(texts []string) func(value string) string {
	var matches []Finding
	scanned := false
	return func(value string) string {
		if s.allow == nil {
			return ""
		}
		if !scanned {
			for _, view := range texts {
				matches = append(matches, s.allow.Detect(view)...)
			}
			scanned = true
			sort.Slice(matches, func(i, j int) bool { return matches[i].Rule < matches[j].Rule })
		}
		for _, match := range matches {
			if strings.Contains(match.Value, value) {
				return match.Rule
			}
		}
		return ""
	}
}

// check tells whether a value counts: ok is false for a value that is not a
// value at all, such as one inside a placeholder, and for a value of a decoded
// view that the text does not hold unchanged. A value that counts but is not
// replaced gets a reason.
func (s *Set) check(text, value string, skipSpans [][]int, allowed func(string) string) (reason, detail string, ok bool) {
	if value == "" || strings.TrimSpace(value) != value || !strings.Contains(text, value) || !s.outsideSkip(text, value, skipSpans) {
		return "", "", false
	}
	if rule := allowed(value); rule != "" {
		return MissAllowed, rule, true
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
