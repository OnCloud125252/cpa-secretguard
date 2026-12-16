package detect

import (
	"math"
	"regexp"
	"slices"
	"strings"
)

// The built-in watch rules. They look for values that the secret rules miss.
// Their results are only reported, never replaced, so they can be loose: a
// false match costs a row in the list of recent secrets, not a changed prompt.
const (
	// WatchAssignment finds a value after a key name that sounds like a
	// secret, as in DB_PASSWORD=value or "api_key": "value".
	WatchAssignment = "watch-assignment"
	// WatchHighEntropy finds long random strings.
	WatchHighEntropy = "watch-high-entropy"
)

// WatchRuleIDs lists the built-in watch rules.
var WatchRuleIDs = []string{WatchAssignment, WatchHighEntropy}

// watchMinLength drops shorter watch values. It is below the default length
// of a secret, because a watch value is never replaced.
const watchMinLength = 6

// WatchOptions configures a Watch.
type WatchOptions struct {
	// DisabledRules are the rules that the settings turn off. Watch runs them.
	DisabledRules []string
	// Rules are the watch rules of the settings, in gitleaks terms.
	Rules []Rule
	// Allow drops values that fully match one of these regular expressions.
	Allow []string
	// Skip keeps matches of this expression, such as placeholders, from being
	// detected.
	Skip *regexp.Regexp
}

// Watch finds values that the secret rules do not replace: values of the
// rules that the settings turn off, and values of the watch rules.
type Watch struct {
	set      *Set
	disabled map[string]bool
}

// NewWatch returns a Watch. A watch rule with the ID of another rule is an
// error.
func NewWatch(options WatchOptions) (*Watch, error) {
	catalog, err := Catalog()
	if err != nil {
		return nil, err
	}
	disabled := map[string]bool{}
	for _, id := range options.DisabledRules {
		disabled[id] = true
	}
	// gitleaks keeps only the rules that the settings turn off. The built-in
	// secret rules that are off join as extra rules, with the watch rules.
	var gitleaksOff []string
	var extra []Rule
	for _, rule := range catalog {
		switch {
		case rule.Source == SourceGitleaks && !disabled[rule.ID]:
			gitleaksOff = append(gitleaksOff, rule.ID)
		case rule.ID == PrivateKeyRule && !disabled[rule.ID]:
			gitleaksOff = append(gitleaksOff, rule.ID)
		}
	}
	for _, rule := range builtinRules {
		if disabled[rule.ID] {
			extra = append(extra, rule)
		}
	}
	for _, rule := range options.Rules {
		if slices.Contains(WatchRuleIDs, rule.ID) {
			return nil, &RuleError{Rule: rule.ID, Field: "id", Message: "has the ID of a built-in watch rule"}
		}
	}
	extra = append(extra, options.Rules...)
	gitleaks, err := NewGitleaks(GitleaksOptions{DisabledRules: gitleaksOff, ExtraRules: extra})
	if err != nil {
		return nil, err
	}
	detectors := []Detector{gitleaks, assignmentDetector{}, highEntropyDetector{}}
	if disabled[PrivateKeyRule] {
		detectors = append(detectors, PrivateKey{})
	}
	set, err := NewSet(SetOptions{MinLength: watchMinLength, Allow: options.Allow, Skip: options.Skip}, detectors...)
	if err != nil {
		return nil, err
	}
	return &Watch{set: set, disabled: disabled}, nil
}

// Detect returns the watch values in text, sorted by value. The caller drops
// the values that the secret rules replace.
func (w *Watch) Detect(text string) []Miss {
	found := w.set.Detect(text)
	misses := make([]Miss, len(found))
	for index, finding := range found {
		reason := MissWatch
		if w.disabled[finding.Rule] {
			reason = MissRuleOff
		}
		misses[index] = Miss{Finding: finding, Reason: reason}
	}
	return misses
}

// assignmentPattern finds a value after a key name with a secret word in it.
// Group 1 is the value. A quote, a closing bracket or a separator ends it.
var assignmentPattern = regexp.MustCompile(
	`(?i)(?:^|[^a-z0-9_])[a-z0-9_.-]*(?:passw(?:or)?d|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|auth)` +
		`[a-z0-9_.-]*["']?\s*[:=]\s*(?:bearer\s+)?["']?([^\s"'` + "`" + `,;<>(){}\[\]]+)`)

// assignmentWords are the secret words of assignmentPattern, as keywords: a
// text without one of them is skipped before the expression runs.
var assignmentWords = []string{"pass", "pwd", "secret", "token", "key", "credential", "auth"}

// notSecretValue matches values that name a secret instead of holding it:
// a variable, a template, a reference in code, or a type.
var notSecretValue = regexp.MustCompile(
	`^(?:[$%][{(]?.*|<.*>|\{\{.*|[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+|` +
		`(?i:true|false|null|none|nil|undefined|required|optional|string|number|boolean|redacted|changeme|example|xxx+|\*+))$`)

// assignmentEntropy drops values with fewer kinds of characters, such as
// "password" or "aaaaaaaa".
const assignmentEntropy = 2.5

type assignmentDetector struct{}

func (assignmentDetector) Detect(text string) []Finding {
	lower := strings.ToLower(text)
	if !slices.ContainsFunc(assignmentWords, func(word string) bool { return strings.Contains(lower, word) }) {
		return nil
	}
	var findings []Finding
	for _, match := range assignmentPattern.FindAllStringSubmatchIndex(text, -1) {
		value := text[match[2]:match[3]]
		if len(value) < watchMinLength || notSecretValue.MatchString(value) || entropy(value) <= assignmentEntropy {
			continue
		}
		findings = append(findings, Finding{Rule: WatchAssignment, Value: value})
	}
	return findings
}

// tokenPattern finds long runs of the characters of keys and tokens. An equals
// sign only ends a token, as base64 padding: inside text it joins a key and
// its value. Runs longer than maxTokenLength are data, such as base64 images
// in text, not keys.
var tokenPattern = regexp.MustCompile(`[A-Za-z0-9+/_\-.~]{24,}={0,2}`)

const (
	maxTokenLength = 1024
	// tokenEntropy: random letters and digits have about 5 bits per
	// character, English words and code names stay below about 4.
	tokenEntropy = 4.2
)

// uuidPattern and hexPattern match IDs and hashes, which are random but not
// secret.
var (
	uuidPattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	hexPattern  = regexp.MustCompile(`^[0-9a-fA-F]+$`)
)

type highEntropyDetector struct{}

func (highEntropyDetector) Detect(text string) []Finding {
	if len(text) < 24 {
		return nil
	}
	var findings []Finding
	for _, token := range tokenPattern.FindAllString(text, -1) {
		token = strings.Trim(token, ".-~")
		if len(token) < 24 || len(token) > maxTokenLength || strings.Contains(token, "//") ||
			uuidPattern.MatchString(token) || hexPattern.MatchString(token) || !mixed(token) || entropy(token) < tokenEntropy {
			continue
		}
		findings = append(findings, Finding{Rule: WatchHighEntropy, Value: token})
	}
	return findings
}

// mixed tells whether a token has a digit, and both small and capital
// letters, as generated keys do.
func mixed(token string) bool {
	var lower, upper, digit bool
	for _, char := range token {
		switch {
		case char >= 'a' && char <= 'z':
			lower = true
		case char >= 'A' && char <= 'Z':
			upper = true
		case char >= '0' && char <= '9':
			digit = true
		}
	}
	return lower && upper && digit
}

// entropy returns the Shannon entropy of text in bits per byte.
func entropy(text string) float64 {
	var counts [256]int
	for index := 0; index < len(text); index++ {
		counts[text[index]]++
	}
	total := float64(len(text))
	result := 0.0
	for _, count := range counts {
		if count > 0 {
			share := float64(count) / total
			result -= share * math.Log2(share)
		}
	}
	return result
}
