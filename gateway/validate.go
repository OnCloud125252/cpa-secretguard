package gateway

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"

	"secretguard/detect"
	"secretguard/redact"
)

// FieldError is a problem with one setting. Field is the setting name, an
// item of a list (allow.2), a field of an extra rule (extra_rules.0.regex), or
// empty for the settings as a whole.
type FieldError struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// ValidationResult is the answer of POST /v0/management/secretguard/validate.
type ValidationResult struct {
	OK     bool         `json:"ok"`
	Errors []FieldError `json:"errors"`
}

// Validate checks a plugin configuration object before it is saved. Saved
// settings that the plugin cannot use make it block every request.
func Validate(raw []byte) ValidationResult {
	config, err := parseConfig(raw)
	if err != nil {
		return invalid(FieldError{Message: err.Error()})
	}
	if errs := checkFields(config); len(errs) > 0 {
		return invalid(errs...)
	}
	// The checks above name the field. build finds any problem that they miss.
	if _, err := build(config); err != nil {
		return invalid(FieldError{Message: err.Error()})
	}
	return ValidationResult{OK: true, Errors: []FieldError{}}
}

func invalid(errs ...FieldError) ValidationResult {
	return ValidationResult{Errors: errs}
}

func checkFields(config Config) []FieldError {
	var errs []FieldError
	fail := func(field, format string, args ...any) {
		errs = append(errs, FieldError{Field: field, Message: fmt.Sprintf(format, args...)})
	}

	for name, value := range map[string]int{
		"max_body_bytes":      config.MaxBodyBytes,
		"min_length":          config.MinLength,
		"scan_cache_entries":  config.ScanCacheEntries,
		"memory_limit_mib":    config.MemoryLimitMiB,
		"request_ttl_seconds": config.RequestTTLSeconds,
	} {
		if value < 0 {
			fail(name, "Must be 0 or more. 0 or an empty value means the default.")
		}
	}

	if strings.TrimSpace(config.KeyFile) != "" {
		if _, err := readKey(config.KeyFile); err != nil {
			fail("key_file", "%s", capitalize(err.Error()))
		}
	} else if path, err := generatedKeyPath(); err != nil {
		fail("key_file", "The plugin cannot find its data directory for its own key: %v. Set a key file.", err)
	} else if _, statErr := os.Stat(path); statErr == nil {
		// A missing own key is fine: the plugin makes it. One that is there
		// must be usable, because the plugin never replaces it.
		if _, err := readKey(path); err != nil {
			fail("key_file", "The plugin's own key is broken: %v", err)
		}
	}

	for index, pattern := range config.Allow {
		if _, err := regexp.Compile(`^(?:` + pattern + `)$`); err != nil {
			fail(fmt.Sprintf("allow.%d", index), "%s", capitalize(err.Error()))
		}
	}

	catalog, err := detect.Catalog()
	if err != nil {
		fail("", "%v", err)
		return errs
	}
	known := map[string]bool{}
	for _, rule := range catalog {
		known[rule.ID] = true
	}
	disabled := map[string]bool{}
	for index, id := range config.DisabledRules {
		disabled[id] = true
		if !known[id] {
			fail(fmt.Sprintf("disabled_rules.%d", index), "No rule has the ID %q. To stop an extra rule, remove it.", id)
		}
	}

	seen := map[string]bool{}
	for index, rule := range config.ExtraRules {
		field := func(name string) string { return fmt.Sprintf("extra_rules.%d.%s", index, name) }
		var ruleError *detect.RuleError
		if err := detect.CheckRule(rule); errors.As(err, &ruleError) {
			fail(field(ruleError.Field), "%s", capitalize(ruleError.Message))
			continue
		}
		switch {
		case seen[rule.ID]:
			fail(field("id"), "Another extra rule has the ID %q.", rule.ID)
		case known[rule.ID] && !disabled[rule.ID]:
			fail(field("id"), "The rule %q exists already. Use another ID, or turn that rule off first.", rule.ID)
		}
		seen[rule.ID] = true
	}

	// A watch rule ID names its rows in the list of recent secrets, so it must
	// not be the ID of a secret rule, on or off.
	watchSeen := map[string]bool{}
	for index, rule := range config.WatchRules {
		field := func(name string) string { return fmt.Sprintf("watch_rules.%d.%s", index, name) }
		var ruleError *detect.RuleError
		if err := detect.CheckRule(rule); errors.As(err, &ruleError) {
			fail(field(ruleError.Field), "%s", capitalize(ruleError.Message))
			continue
		}
		switch {
		case watchSeen[rule.ID]:
			fail(field("id"), "Another watch rule has the ID %q.", rule.ID)
		case known[rule.ID] || seen[rule.ID] || slices.Contains(detect.WatchRuleIDs, rule.ID):
			fail(field("id"), "The rule %q exists already. Use another ID.", rule.ID)
		}
		watchSeen[rule.ID] = true
	}
	return errs
}

func capitalize(text string) string {
	if text == "" {
		return text
	}
	return strings.ToUpper(text[:1]) + text[1:]
}

// TestRequest is the body of POST /v0/management/secretguard/test: settings
// that may not be saved yet, and a value to check with them.
type TestRequest struct {
	Settings json.RawMessage `json:"settings"`
	Value    string          `json:"value"`
}

// TestFinding is one value that a rule found. Reason is "replaced",
// "allowed" (Allow names the pattern), "too_short", or "watch" for a value
// that only a watch rule or a rule that is off finds. A watch value is listed
// in the recent secrets, but not replaced.
type TestFinding struct {
	Rule     string `json:"rule"`
	Match    string `json:"match"`
	Replaced bool   `json:"replaced"`
	Reason   string `json:"reason"`
	Allow    string `json:"allow,omitempty"`
}

// TestResult is the answer of POST /v0/management/secretguard/test.
type TestResult struct {
	OK       bool          `json:"ok"`
	Errors   []FieldError  `json:"errors"`
	Findings []TestFinding `json:"findings"`
}

// maxTestValue limits the text that the test checks: a test is for a few
// lines that a person types.
const maxTestValue = 64 << 10

// Test reports what the plugin does with a value under the given settings.
// It answers with the matches, so the caller sees which part a rule found.
func Test(raw []byte) TestResult {
	var request TestRequest
	if err := json.Unmarshal(raw, &request); err != nil {
		return TestResult{Errors: []FieldError{{Message: "The request is not valid JSON."}}, Findings: []TestFinding{}}
	}
	if len(request.Value) > maxTestValue {
		return TestResult{Errors: []FieldError{{Field: "value", Message: fmt.Sprintf("The value is longer than %d KiB.", maxTestValue>>10)}}, Findings: []TestFinding{}}
	}
	settings := []byte(request.Settings)
	if len(settings) == 0 {
		settings = []byte("{}")
	}
	if validation := Validate(settings); !validation.OK {
		return TestResult{Errors: validation.Errors, Findings: []TestFinding{}}
	}
	config, _ := parseConfig(settings)
	values := effective(config)
	// Without the allow list and the length limit, so the result can say why a
	// match is not replaced.
	detector, err := redact.NewDetector(detect.Options{MinLength: 1, DisabledRules: values.DisabledRules, ExtraRules: values.ExtraRules})
	if err != nil {
		return TestResult{Errors: []FieldError{{Message: err.Error()}}, Findings: []TestFinding{}}
	}
	allow := make([]*regexp.Regexp, len(values.Allow))
	for index, pattern := range values.Allow {
		allow[index] = regexp.MustCompile(`^(?:` + pattern + `)$`)
	}
	findings := []TestFinding{}
	for _, found := range detector.Detect(request.Value) {
		finding := TestFinding{Rule: found.Rule, Match: found.Value, Replaced: true, Reason: "replaced"}
		for index, pattern := range allow {
			if pattern.MatchString(found.Value) {
				finding.Replaced, finding.Reason, finding.Allow = false, "allowed", values.Allow[index]
				break
			}
		}
		if finding.Replaced && len(found.Value) < values.MinLength {
			finding.Replaced, finding.Reason = false, "too_short"
		}
		findings = append(findings, finding)
	}
	// The watch values, as the list of recent secrets would show them.
	watch, err := newWatch(values)
	if err != nil {
		return TestResult{Errors: []FieldError{{Message: err.Error()}}, Findings: []TestFinding{}}
	}
	for _, miss := range watch.Detect(request.Value) {
		if !slices.ContainsFunc(findings, func(finding TestFinding) bool { return finding.Match == miss.Value }) {
			findings = append(findings, TestFinding{Rule: miss.Rule, Match: miss.Value, Reason: "watch"})
		}
	}
	return TestResult{OK: true, Errors: []FieldError{}, Findings: findings}
}
