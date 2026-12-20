package detect

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"secretguard/internal/fake"
)

func ruleKeys(engine *Engine) map[string]RuleInfo {
	keys := map[string]RuleInfo{}
	for _, rule := range engine.Rules {
		keys[rule.Key] = rule
	}
	return keys
}

func TestDefaultRulesets(t *testing.T) {
	engine := newTestEngine(t, Options{})
	keys := ruleKeys(engine)
	for _, key := range []string{"gitleaks/github-pat", "gitleaks/generic-api-key", "gitleaks/private-key", "secretguard/sk-prefixed-key", "secretguard/private-key"} {
		if _, ok := keys[key]; !ok {
			t.Errorf("rule %s is missing", key)
		}
	}
	// The gitleaks default set has 222 rules.
	if len(engine.Rules) < 200 {
		t.Fatalf("the default rules are %d", len(engine.Rules))
	}
	for _, name := range BundledNames {
		if _, err := RuleIDs(Ruleset{Name: name}); err != nil {
			t.Errorf("bundled ruleset %s: %v", name, err)
		}
	}
}

func TestEmptyRulesetsRunNoRuleset(t *testing.T) {
	engine := newTestEngine(t, Options{Replace: Section{Rulesets: []Ruleset{}}})
	if len(engine.Rules) != 0 {
		t.Fatalf("rules = %d", len(engine.Rules))
	}
	if found := engine.Replace.Detect("token " + fake.GitHubToken(1)); len(found) != 0 {
		t.Fatalf("found = %v", found)
	}
}

func TestOwnRuleset(t *testing.T) {
	value := "itk_" + fake.Random(2, 32)
	toml := `
[allowlist]
regexes = ['''itk_0{32}''']

[[rules]]
id = "internal-token"
regex = '''\b(itk_[A-Za-z0-9]{32})\b'''
keywords = ["itk_"]
`
	engine := newTestEngine(t, Options{Replace: Section{Rulesets: []Ruleset{{Name: "company", TOML: toml}}}})
	found := engine.Replace.Detect("use " + value + " or itk_" + strings.Repeat("0", 32))
	if len(found) != 1 || found[0].Rule != "company/internal-token" || found[0].Value != value {
		t.Fatalf("the ruleset allowlist must apply to its rules: %v", found)
	}
}

func TestBundledRulesetCanBeEdited(t *testing.T) {
	text, _ := Bundled(BundledSecretguard)
	edited := strings.Replace(text, `id = "sk-prefixed-key"`, `id = "sk-key"`, 1)
	engine := newTestEngine(t, Options{Replace: Section{Rulesets: []Ruleset{{Name: BundledSecretguard, TOML: edited}}}})
	if _, ok := ruleKeys(engine)["secretguard/sk-key"]; !ok {
		t.Fatalf("the edited TOML is not used: %v", engine.Rules)
	}
}

func TestRulesetErrors(t *testing.T) {
	for name, test := range map[string]struct {
		options Options
		want    string
	}{
		"no TOML":        {Options{Allow: Section{Rulesets: []Ruleset{{Name: "mine"}}}}, "needs the TOML"},
		"bad TOML":       {Options{Allow: Section{Rulesets: []Ruleset{{Name: "mine", TOML: "[[rules]\nid ="}}}}, "not valid"},
		"no rules":       {Options{Allow: Section{Rulesets: []Ruleset{{Name: "mine", TOML: "title = 'x'"}}}}, "no [[rules]]"},
		"bad regex":      {Options{Allow: Section{Rulesets: []Ruleset{{Name: "mine", TOML: "[[rules]]\nid = 'x'\nregex = '('"}}}}, `rule "x": regex`},
		"bad allowlist":  {Options{Allow: Section{Rulesets: []Ruleset{{Name: "mine", TOML: "[[rules]]\nid = 'x'\nregex = 'a'\n[[rules.allowlists]]\nregexes = ['(']"}}}}, "not a valid"},
		"extend":         {Options{Allow: Section{Rulesets: []Ruleset{{Name: "mine", TOML: "[extend]\nuseDefault = true\n[[rules]]\nid = 'x'\nregex = 'a'"}}}}, "[extend]"},
		"same name":      {Options{Watch: Section{Rulesets: []Ruleset{{Name: BundledGitleaks}}}}, "another ruleset"},
		"extra name":     {Options{Allow: Section{Rulesets: []Ruleset{{Name: ExtraRuleset, TOML: "[[rules]]\nid = 'x'\nregex = 'a'"}}}}, "extra rules"},
		"unknown off":    {Options{Replace: disabling([]string{"no-such-rule"}, nil)}, "no-such-rule"},
		"same extra id":  {Options{Replace: Section{Extra: []Rule{{ID: "x", Regex: "a"}}}, Watch: Section{Extra: []Rule{{ID: "x", Regex: "b"}}}}, "another extra rule"},
		"slash in an id": {Options{Replace: Section{Extra: []Rule{{ID: "a/b", Regex: "a"}}}}, "slash"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := New(test.options)
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("error = %v, want %q", err, test.want)
			}
		})
	}
}

func TestRuleIDsKeepTheOrder(t *testing.T) {
	ids, err := RuleIDs(Ruleset{Name: BundledSecretguard})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(ids, []string{"sk-prefixed-key", "jwt-any-boundary", "url-credentials", "private-key", "google-oauth-client-secret", "secret-hex64", "password-assignment", "generic-assignment"}) {
		t.Fatalf("ids = %v", ids)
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
