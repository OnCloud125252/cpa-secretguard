package gateway

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"

	"secretguard/detect"
	"secretguard/notify"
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

	errs = append(errs, checkRules(config.Rules)...)
	for _, problem := range notify.CheckAll(config.Webhooks) {
		fail("webhooks."+problem.Field, "%s", problem.Message)
	}
	return errs
}

// checkRules checks each ruleset and extra rule on its own, so each error
// names its field: rules.<section>.rulesets.<index>.name, .toml, or
// .disabled.<index>, and rules.<section>.extra.<index>.<field>.
func checkRules(rules RulesConfig) []FieldError {
	var errs []FieldError
	fail := func(field, format string, args ...any) {
		errs = append(errs, FieldError{Field: field, Message: fmt.Sprintf(format, args...)})
	}
	names := map[string]bool{}
	extraIDs := map[string]bool{}
	for _, section := range []struct {
		name     string
		settings detect.Section
	}{{"replace", rules.Replace}, {"allow", rules.Allow}, {"watch", rules.Watch}} {
		for index, ruleset := range section.settings.Rulesets {
			field := func(name string) string { return fmt.Sprintf("rules.%s.rulesets.%d.%s", section.name, index, name) }
			if err := detect.CheckRulesetName(ruleset.Name); err != nil {
				fail(field("name"), "%s", capitalize(err.Error())+".")
			} else if names[ruleset.Name] {
				fail(field("name"), "Another ruleset has the name %q.", ruleset.Name)
			}
			names[ruleset.Name] = true
			ids, err := detect.RuleIDs(ruleset)
			if err != nil {
				fail(field("toml"), "%s", capitalize(err.Error())+".")
				continue
			}
			for disabledIndex, id := range ruleset.Disabled {
				if !slices.Contains(ids, id) {
					fail(fmt.Sprintf("%s.%d", field("disabled"), disabledIndex), "The ruleset has no rule with the ID %q.", id)
				}
			}
		}
		for index, rule := range section.settings.Extra {
			field := func(name string) string { return fmt.Sprintf("rules.%s.extra.%d.%s", section.name, index, name) }
			var ruleError *detect.RuleError
			if err := detect.CheckRule(rule); errors.As(err, &ruleError) {
				fail(field(ruleError.Field), "%s", capitalize(ruleError.Message)+".")
				continue
			}
			if extraIDs[rule.ID] {
				fail(field("id"), "Another extra rule has the ID %q.", rule.ID)
			}
			extraIDs[rule.ID] = true
		}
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
// "allowed" (Allow names the allow rule), "too_short", "rule_off" for a value
// that only a replace rule that is off finds, or "watch" for a value that only
// a watch rule finds. The recent secrets list the values of rule_off and
// watch, but the plugin does not replace them.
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
	engine, err := newEngine(config)
	if err != nil {
		return TestResult{Errors: []FieldError{{Message: err.Error()}}, Findings: []TestFinding{}}
	}
	findings := []TestFinding{}
	found, misses := engine.Replace.Inspect(request.Value)
	for _, finding := range found {
		findings = append(findings, TestFinding{Rule: finding.Rule, Match: finding.Value, Replaced: true, Reason: "replaced"})
	}
	for _, miss := range misses {
		finding := TestFinding{Rule: miss.Rule, Match: miss.Value, Reason: miss.Reason}
		if miss.Reason == detect.MissAllowed {
			finding.Allow = miss.Detail
		}
		findings = append(findings, finding)
	}
	// The watch values, as the list of recent secrets would show them.
	for _, miss := range engine.Watch.Detect(request.Value) {
		if !slices.ContainsFunc(findings, func(finding TestFinding) bool { return finding.Match == miss.Value }) {
			findings = append(findings, TestFinding{Rule: miss.Rule, Match: miss.Value, Reason: miss.Reason})
		}
	}
	return TestResult{OK: true, Errors: []FieldError{}, Findings: findings}
}
