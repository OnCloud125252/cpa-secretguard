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
	return &Set{detectors: detectors, minLength: options.MinLength, allow: allow, skip: options.Skip}, nil
}

// MinLength returns the shortest value the set reports.
func (s *Set) MinLength() int {
	return s.minLength
}

// Detect returns the distinct findings in text, sorted by value.
func (s *Set) Detect(text string) []Finding {
	if len(text) < s.minLength {
		return nil
	}
	var skipSpans [][]int
	if s.skip != nil {
		skipSpans = s.skip.FindAllStringIndex(text, -1)
	}
	byValue := map[string]string{}
	for _, detector := range s.detectors {
		for _, finding := range detector.Detect(text) {
			if !s.keep(text, finding.Value, skipSpans) {
				continue
			}
			// Several rules can report one value. Keep the smallest rule ID so
			// the result does not depend on detector or map order.
			if existing, ok := byValue[finding.Value]; !ok || finding.Rule < existing {
				byValue[finding.Value] = finding.Rule
			}
		}
	}
	if len(byValue) == 0 {
		return nil
	}
	findings := make([]Finding, 0, len(byValue))
	for value, rule := range byValue {
		findings = append(findings, Finding{Rule: rule, Value: value})
	}
	sort.Slice(findings, func(i, j int) bool { return findings[i].Value < findings[j].Value })
	return findings
}

func (s *Set) keep(text, value string, skipSpans [][]int) bool {
	if len(value) < s.minLength || strings.TrimSpace(value) != value {
		return false
	}
	for _, allow := range s.allow {
		if allow.MatchString(value) {
			return false
		}
	}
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
