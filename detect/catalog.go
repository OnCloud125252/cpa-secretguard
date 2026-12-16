package detect

import (
	"fmt"
	"regexp"
	"sync"
)

// Rule sources in the catalog.
const (
	SourceGitleaks = "gitleaks"
	SourceBuiltin  = "builtin"
	SourceExtra    = "extra"
)

// PrivateKeyRule is the ID of the PEM private key detector. gitleaks has a
// rule with the same ID, so turning it off turns off both.
const PrivateKeyRule = "private-key"

// RuleInfo names one rule of the default set.
type RuleInfo struct {
	ID     string
	Source string
}

// The gitleaks rules come from the configuration compiled into gitleaks, so
// they are read once.
var gitleaksRuleIDs = sync.OnceValues(func() ([]string, error) {
	config, err := loadDefaultConfig()
	if err != nil {
		return nil, err
	}
	return append([]string(nil), config.OrderedRules...), nil
})

// Catalog returns every rule that the default set can run, before options
// turn rules off or add extra rules.
func Catalog() ([]RuleInfo, error) {
	ids, err := gitleaksRuleIDs()
	if err != nil {
		return nil, fmt.Errorf("load gitleaks rules: %w", err)
	}
	rules := make([]RuleInfo, 0, len(ids)+len(builtinRules))
	for _, id := range ids {
		source := SourceGitleaks
		if id == PrivateKeyRule {
			source = SourceBuiltin
		}
		rules = append(rules, RuleInfo{ID: id, Source: source})
	}
	for _, rule := range builtinRules {
		rules = append(rules, RuleInfo{ID: rule.ID, Source: SourceBuiltin})
	}
	return rules, nil
}

// RuleError is a problem with one field of an extra rule. Field is the YAML
// name of the field.
type RuleError struct {
	Rule    string
	Field   string
	Message string
}

func (e *RuleError) Error() string {
	if e.Rule == "" {
		return "extra rule: " + e.Message
	}
	return fmt.Sprintf("extra rule %q: %s", e.Rule, e.Message)
}

// maxEntropy is the highest Shannon entropy of a string, in bits per byte.
const maxEntropy = 8

// CheckRule reports the first problem of an extra rule on its own, without the
// rules it would join.
func CheckRule(rule Rule) error {
	fail := func(field, message string) error {
		return &RuleError{Rule: rule.ID, Field: field, Message: message}
	}
	if rule.ID == "" {
		return fail("id", "needs an id")
	}
	if rule.Regex == "" {
		return fail("regex", "needs a regex")
	}
	compiled, err := regexp.Compile(rule.Regex)
	if err != nil {
		return fail("regex", err.Error())
	}
	if rule.SecretGroup < 0 || rule.SecretGroup > compiled.NumSubexp() {
		return fail("secret_group", fmt.Sprintf("secret_group %d does not exist: the regex has %d capture groups", rule.SecretGroup, compiled.NumSubexp()))
	}
	if rule.Entropy < 0 || rule.Entropy > maxEntropy {
		return fail("entropy", fmt.Sprintf("entropy must be from 0 to %d bits per character", maxEntropy))
	}
	return nil
}
