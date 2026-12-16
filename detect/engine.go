package detect

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	gitleaksconfig "github.com/zricethezav/gitleaks/v8/config"
	gitleaksdetect "github.com/zricethezav/gitleaks/v8/detect"
)

// Options configures an Engine.
type Options struct {
	// MinLength drops shorter values of the replace rules. Short values cause
	// many false replacements when a value is replaced everywhere it occurs.
	MinLength int
	// Replace finds the values to replace. Allow finds values that are never
	// replaced: an allow match must cover the whole value. Watch finds values
	// that are only listed, with the replace rules that are off.
	Replace, Allow, Watch Section
	// Skip keeps matches of this expression, such as placeholders, from being
	// detected.
	Skip *regexp.Regexp
}

// RuleInfo is one rule of the replace section. Key is <ruleset>/<ID>, and
// Ruleset is ExtraRuleset for an extra rule.
type RuleInfo struct {
	Key      string
	Ruleset  string
	ID       string
	Disabled bool
}

// Engine holds the detectors of one configuration.
type Engine struct {
	// Replace finds the values to replace.
	Replace *Set
	// Watch finds the values that the replace rules do not replace.
	Watch *Watch
	// Rules lists the replace rules, also the ones that are off, in the order
	// of the settings.
	Rules []RuleInfo
}

// watchMinLength drops shorter watch values. It is below the default length
// of a secret, because a watch value is never replaced.
const watchMinLength = 6

// New compiles the rules of each section into one gitleaks detector, so a
// text is scanned once per section, whatever the number of rulesets.
func New(options Options) (*Engine, error) {
	if options.Replace.Rulesets == nil {
		options.Replace.Rulesets = DefaultReplace()
	}
	if options.Watch.Rulesets == nil {
		options.Watch.Rulesets = DefaultWatch()
	}
	names := map[string]bool{}
	extraIDs := map[string]bool{}
	replace, err := compileSection("replace", options.Replace, names, extraIDs)
	if err != nil {
		return nil, err
	}
	allow, err := compileSection("allow", options.Allow, names, extraIDs)
	if err != nil {
		return nil, err
	}
	watch, err := compileSection("watch", options.Watch, names, extraIDs)
	if err != nil {
		return nil, err
	}
	var allowDetector Detector
	if len(allow.on) > 0 {
		allowDetector = newGitleaks(allow.on)
	}
	off := map[string]bool{}
	for _, rule := range replace.off {
		off[rule.RuleID] = true
	}
	return &Engine{
		Replace: &Set{detector: newGitleaks(replace.on), allow: allowDetector, minLength: options.MinLength, skip: options.Skip},
		Watch: &Watch{
			// The replace rules that are off run here, so their values show.
			set: &Set{detector: newGitleaks(append(watch.on, replace.off...)), allow: allowDetector, minLength: watchMinLength, skip: options.Skip},
			off: off,
		},
		Rules: replace.rules,
	}, nil
}

type compiledSection struct {
	on, off []gitleaksconfig.Rule
	rules   []RuleInfo
}

// compileSection reads the rulesets and extra rules of a section. names and
// extraIDs hold the ruleset names and extra rule IDs of the sections before,
// which must not repeat.
func compileSection(section string, settings Section, names, extraIDs map[string]bool) (compiledSection, error) {
	var compiled compiledSection
	for _, ruleset := range settings.Rulesets {
		fail := func(err error) (compiledSection, error) {
			return compiledSection{}, fmt.Errorf("%s ruleset %q: %w", section, ruleset.Name, err)
		}
		if err := CheckRulesetName(ruleset.Name); err != nil {
			return fail(err)
		}
		if names[ruleset.Name] {
			return fail(fmt.Errorf("another ruleset has this name"))
		}
		names[ruleset.Name] = true
		parsed, err := parseRuleset(ruleset)
		if err != nil {
			return fail(err)
		}
		disabled := map[string]bool{}
		for _, id := range ruleset.Disabled {
			disabled[id] = true
		}
		for _, rule := range parsed.rules {
			delete(disabled, rule.RuleID)
			off := slices.Contains(ruleset.Disabled, rule.RuleID)
			compiled.rules = append(compiled.rules, RuleInfo{Key: RuleKey(ruleset.Name, rule.RuleID), Ruleset: ruleset.Name, ID: rule.RuleID, Disabled: off})
			if off {
				compiled.off = append(compiled.off, keyed(ruleset.Name, rule, parsed.allowlists))
			} else {
				compiled.on = append(compiled.on, keyed(ruleset.Name, rule, parsed.allowlists))
			}
		}
		for _, id := range ruleset.Disabled {
			if disabled[id] {
				return fail(fmt.Errorf("the turned-off rule %q is not in the ruleset", id))
			}
		}
	}
	// A rule that another rule needs must run with it.
	for _, rule := range compiled.on {
		for _, required := range rule.RequiredRules {
			if slices.ContainsFunc(compiled.off, func(off gitleaksconfig.Rule) bool { return off.RuleID == required.RuleID }) {
				return compiledSection{}, fmt.Errorf("%s rule %q needs the rule %q, which is off", section, rule.RuleID, required.RuleID)
			}
		}
	}
	for _, rule := range settings.Extra {
		if err := CheckRule(rule); err != nil {
			return compiledSection{}, fmt.Errorf("%s %w", section, err)
		}
		if extraIDs[rule.ID] {
			return compiledSection{}, fmt.Errorf("%s extra rule %q: another extra rule has this id", section, rule.ID)
		}
		extraIDs[rule.ID] = true
		converted := extraRule(rule)
		compiled.on = append(compiled.on, converted)
		compiled.rules = append(compiled.rules, RuleInfo{Key: converted.RuleID, Ruleset: ExtraRuleset, ID: rule.ID})
	}
	return compiled, nil
}

// Gitleaks runs gitleaks rules.
type Gitleaks struct {
	detector *gitleaksdetect.Detector
}

func newGitleaks(rules []gitleaksconfig.Rule) *Gitleaks {
	config := gitleaksconfig.Config{Rules: map[string]gitleaksconfig.Rule{}, Keywords: map[string]struct{}{}}
	for _, rule := range rules {
		config.Rules[rule.RuleID] = rule
		config.OrderedRules = append(config.OrderedRules, rule.RuleID)
		for _, keyword := range rule.Keywords {
			config.Keywords[keyword] = struct{}{}
		}
	}
	return &Gitleaks{detector: gitleaksdetect.NewDetector(config)}
}

// Detect returns the gitleaks findings in text.
func (g *Gitleaks) Detect(text string) []Finding {
	results := g.detector.DetectString(text)
	findings := make([]Finding, 0, len(results))
	for _, result := range results {
		// gitleaks trims newlines from the match. The value must still be an
		// exact substring of text, or it cannot be replaced.
		if result.Secret == "" || !strings.Contains(text, result.Secret) {
			continue
		}
		findings = append(findings, Finding{Rule: result.RuleID, Value: result.Secret})
	}
	return findings
}
