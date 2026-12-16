package detect

import (
	"regexp"
	"strings"
	"testing"

	"secretguard/internal/fake"
)

func newTestEngine(t *testing.T, options Options) *Engine {
	t.Helper()
	if options.MinLength == 0 {
		options.MinLength = 8
	}
	engine, err := New(options)
	if err != nil {
		t.Fatal(err)
	}
	return engine
}

func newTestSet(t *testing.T, options Options) *Set {
	t.Helper()
	return newTestEngine(t, options).Replace
}

// disabling turns rules of the default replace rulesets off.
func disabling(gitleaks []string, secretguard []string) Section {
	return Section{Rulesets: []Ruleset{{Name: BundledGitleaks, Disabled: gitleaks}, {Name: BundledSecretguard, Disabled: secretguard}}}
}

func values(findings []Finding) []string {
	out := make([]string, len(findings))
	for i, finding := range findings {
		out[i] = finding.Value
	}
	return out
}

func TestGitleaksRules(t *testing.T) {
	set := newTestSet(t, Options{})
	token := fake.GitHubToken(1)
	aws := fake.AWSKeyID(2)
	found := set.Detect("export GITHUB_TOKEN=" + token + "\naws id " + aws)
	got := strings.Join(values(found), ",")
	if !strings.Contains(got, token) || !strings.Contains(got, aws) {
		t.Fatalf("missing findings: %v", found)
	}
}

func TestSecretguardRules(t *testing.T) {
	set := newTestSet(t, Options{})
	skKey := "sk-" + "kimi-" + fake.Random(6, 48)
	jwt := "ey" + "J" + fake.Random(7, 20) + ".ey" + "J" + fake.Random(8, 40) + "." + fake.Random(9, 43)
	password := fake.Random(10, 16)
	found := strings.Join(values(set.Detect(strings.Join([]string{
		"KIMI_KEY=" + skKey,
		"https://app.test/cb?token=" + jwt + "&next=1",
		"postgres://app:" + password + "@db:5432/app",
	}, "\n"))), ",")
	for name, want := range map[string]string{"sk key": skKey, "jwt in URL": jwt, "URL password": password} {
		if !strings.Contains(found, want) {
			t.Errorf("%s not found in %q", name, found)
		}
	}
	for _, text := range []string{
		"class task-list-item-checkbox-wrapper2",
		"ssh-keygen -t sk-ssh-ed25519@openssh.com",
		"postgres://user:password@localhost/app",
	} {
		if found := set.Detect(text); len(found) != 0 {
			t.Errorf("false finding in %q: %v", text, found)
		}
	}
}

func TestPrivateKey(t *testing.T) {
	set := newTestSet(t, Options{})
	lines := fake.PrivateKeyLines(3, 4)
	complete := strings.Join(lines, "\n")
	cases := map[string]struct {
		text string
		want string
	}{
		"complete":        {"key:\n" + complete + "\nnext line", complete},
		"escaped breaks":  {`{"pem":"` + strings.Join(lines, `\n`) + `"}`, strings.Join(lines, `\n`)},
		"cut, then prose": {strings.Join(lines[:3], "\n") + "\n\nThe output was cut here", strings.Join(lines[:3], "\n")},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			found := set.Detect(test.text)
			for _, finding := range found {
				if finding.Value == test.want {
					return
				}
			}
			t.Fatalf("want the key block, got %q", values(found))
		})
	}
	if found := set.Detect(`if line == "` + lines[0] + `" {`); len(found) != 0 {
		t.Fatalf("a BEGIN line alone is not a key: %q", values(found))
	}
}

func TestFilters(t *testing.T) {
	token := fake.GitHubToken(4)
	t.Run("allow", func(t *testing.T) {
		set := newTestSet(t, Options{Allow: Section{Extra: []Rule{{ID: "this-token", Regex: regexp.QuoteMeta(token)}}}})
		if found := set.Detect("token " + token); len(found) != 0 {
			t.Fatalf("allowed value reported: %v", found)
		}
	})
	t.Run("allow must cover the whole value", func(t *testing.T) {
		set := newTestSet(t, Options{Allow: Section{Extra: []Rule{{ID: "prefix", Regex: regexp.QuoteMeta(token[:12])}}}})
		if found := set.Detect("token " + token); len(found) != 1 {
			t.Fatalf("a part of the value must not allow it: %v", found)
		}
	})
	t.Run("skip placeholder", func(t *testing.T) {
		skip := regexp.MustCompile(`\[\[SECRET_[A-Z2-7]{8}\]\]`)
		set := newTestSet(t, Options{Skip: skip, Replace: Section{Rulesets: []Ruleset{}, Extra: []Rule{{ID: "anything-upper", Regex: `[A-Z0-9_]{12,}`}}}})
		if found := set.Detect("value [[SECRET_ABCDEFGH]] here"); len(found) != 0 {
			t.Fatalf("placeholder detected: %v", found)
		}
	})
	t.Run("disabled rule", func(t *testing.T) {
		set := newTestSet(t, Options{Replace: disabling([]string{"github-pat"}, nil)})
		for _, finding := range set.Detect("token " + token) {
			if finding.Rule == "gitleaks/github-pat" {
				t.Fatalf("disabled rule reported: %v", finding)
			}
		}
	})
	t.Run("extra rule", func(t *testing.T) {
		value := "corp_" + fake.Random(5, 20)
		set := newTestSet(t, Options{Replace: Section{Extra: []Rule{{ID: "corp-token", Regex: `corp_[A-Za-z0-9]{20}`, Keywords: []string{"corp_"}}}}})
		found := set.Detect("use " + value)
		if len(found) != 1 || found[0].Rule != "extra/corp-token" || found[0].Value != value {
			t.Fatalf("extra rule: %v", found)
		}
	})
	t.Run("bad extra rule", func(t *testing.T) {
		if _, err := New(Options{Replace: Section{Extra: []Rule{{ID: "bad", Regex: `(`}}}}); err == nil {
			t.Fatal("want an error")
		}
	})
}
