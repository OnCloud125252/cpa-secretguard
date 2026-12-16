package detect

import (
	"errors"
	"strings"
	"testing"

	"secretguard/internal/fake"
)

func TestCatalog(t *testing.T) {
	rules, err := Catalog()
	if err != nil {
		t.Fatal(err)
	}
	sources := map[string]string{}
	for _, rule := range rules {
		if _, seen := sources[rule.ID]; seen {
			t.Fatalf("rule %s listed twice", rule.ID)
		}
		sources[rule.ID] = rule.Source
	}
	for id, want := range map[string]string{
		"github-pat":       SourceGitleaks,
		"generic-api-key":  SourceGitleaks,
		"sk-prefixed-key":  SourceBuiltin,
		"jwt-any-boundary": SourceBuiltin,
		"url-credentials":  SourceBuiltin,
		PrivateKeyRule:     SourceBuiltin,
	} {
		if sources[id] != want {
			t.Errorf("%s source = %q, want %q", id, sources[id], want)
		}
	}
	// The gitleaks default set has 222 rules, and private-key is one of them.
	if len(rules) < 200 {
		t.Fatalf("catalog has %d rules", len(rules))
	}
}

func TestBuiltinRulesCanBeTurnedOff(t *testing.T) {
	skKey := "sk-" + "kimi-" + fake.Random(6, 48)
	set := newTestSet(t, Options{DisabledRules: []string{"sk-prefixed-key", "url-credentials"}})
	for _, finding := range set.Detect("KIMI_KEY=" + skKey) {
		if finding.Rule == "sk-prefixed-key" {
			t.Fatalf("turned-off built-in rule reported: %v", finding)
		}
	}
}

func TestPrivateKeyRuleTurnsOffBothDetectors(t *testing.T) {
	key := strings.Join(fake.PrivateKeyLines(3, 4), "\n")
	set := newTestSet(t, Options{DisabledRules: []string{PrivateKeyRule}})
	if found := set.Detect("key:\n" + key); len(found) != 0 {
		t.Fatalf("private key found with the rule turned off: %v", found)
	}
}

func TestUnknownDisabledRule(t *testing.T) {
	if _, err := NewDefault(Options{DisabledRules: []string{"no-such-rule"}}); err == nil {
		t.Fatal("want an error")
	}
}

func TestCheckRule(t *testing.T) {
	for name, test := range map[string]struct {
		rule  Rule
		field string
	}{
		"no id":            {Rule{Regex: "a"}, "id"},
		"no regex":         {Rule{ID: "x"}, "regex"},
		"bad regex":        {Rule{ID: "x", Regex: "("}, "regex"},
		"group too large":  {Rule{ID: "x", Regex: "a(b)", SecretGroup: 2}, "secret_group"},
		"negative group":   {Rule{ID: "x", Regex: "a", SecretGroup: -1}, "secret_group"},
		"entropy above 8":  {Rule{ID: "x", Regex: "a", Entropy: 9}, "entropy"},
		"negative entropy": {Rule{ID: "x", Regex: "a", Entropy: -1}, "entropy"},
	} {
		t.Run(name, func(t *testing.T) {
			var ruleError *RuleError
			if err := CheckRule(test.rule); !errors.As(err, &ruleError) || ruleError.Field != test.field {
				t.Fatalf("error = %v, want field %s", err, test.field)
			}
		})
	}
	// Go syntax, as gitleaks uses: case flags and named groups.
	if err := CheckRule(Rule{ID: "x", Regex: `(?i)\b(?P<token>itk_[a-z0-9]{32})\b`, SecretGroup: 1, Entropy: 3.5}); err != nil {
		t.Fatal(err)
	}
}

func TestExtraRuleWithExistingID(t *testing.T) {
	_, err := NewDefault(Options{ExtraRules: []Rule{{ID: "github-pat", Regex: "a"}}})
	var ruleError *RuleError
	if !errors.As(err, &ruleError) || ruleError.Field != "id" {
		t.Fatalf("error = %v", err)
	}
}
