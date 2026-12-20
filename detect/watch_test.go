package detect

import (
	"testing"

	"secretguard/internal/fake"
)

func detectWatch(t *testing.T, options Options, text string) map[string]Miss {
	t.Helper()
	found := map[string]Miss{}
	for _, miss := range newTestEngine(t, options).Watch.Detect(text) {
		found[miss.Value] = miss
	}
	return found
}

func TestWatchAssignment(t *testing.T) {
	// secretguard/password-assignment replaces a password with a digit or a
	// symbol, so only a password of letters only is left for the watch.
	password := "CorrectHorseStaple"
	found := detectWatch(t, Options{}, "DB_PASSWORD="+password+"\nAPI_TOKEN=${API_TOKEN}\npassword: changeme\nconfig.api_key = settings.api_key")
	if found[password].Rule != WatchAssignment || found[password].Reason != MissWatch {
		t.Fatalf("the password is not found: %+v", found)
	}
	if len(found) != 1 {
		t.Fatalf("references and examples must not count: %+v", found)
	}
}

func TestWatchHighEntropy(t *testing.T) {
	token := fake.Random(3, 32)
	text := "deploy " + token + " sha 3f786850e387550fdab836ed7e6dc881de23001b id 0b6e1c52-2f3a-4c8e-9d1e-5a7b3c9d2e1f name ThisIsAVeryLongFunctionName path /usr/local/share/" + fake.Random(4, 30) + "//x"
	found := detectWatch(t, Options{}, text)
	if found[token].Rule != WatchHighEntropy {
		t.Fatalf("the token is not found: %+v", found)
	}
	if len(found) != 1 {
		t.Fatalf("hashes, UUIDs, names and paths must not count: %+v", found)
	}
	long := fake.Random(5, 2000)
	if found := detectWatch(t, Options{}, "data "+long); len(found) != 0 {
		t.Fatalf("a long run is data, not a key: %d values", len(found))
	}
}

func TestWatchRunsTheRulesThatAreOff(t *testing.T) {
	token := fake.GitHubToken(4)
	found := detectWatch(t, Options{Replace: disabling([]string{"github-pat"}, nil)}, "token "+token)
	if found[token].Reason != MissRuleOff || found[token].Rule != "gitleaks/github-pat" {
		t.Fatalf("found = %+v", found)
	}
	if found := detectWatch(t, Options{}, "token "+token); found[token].Rule == "gitleaks/github-pat" {
		t.Fatal("a rule that is on must not run in the watch")
	}
}

func TestWatchExtraRulesAndAllow(t *testing.T) {
	rule := Rule{ID: "my-watch", Regex: `\bzz_([a-z]{6,})\b`, SecretGroup: 1}
	options := Options{
		Watch: Section{Extra: []Rule{rule}},
		Allow: Section{Extra: []Rule{{ID: "allowed", Regex: `allowedvalue`}}},
	}
	found := detectWatch(t, options, "zz_hidevalue zz_allowedvalue")
	if found["hidevalue"].Rule != "extra/my-watch" || found["hidevalue"].Reason != MissWatch {
		t.Fatalf("found = %+v", found)
	}
	if _, ok := found["allowedvalue"]; ok {
		t.Fatal("an allowed value must not count")
	}
}

func TestInspectReportsDroppedValues(t *testing.T) {
	rule := Rule{ID: "tk", Regex: `\btk_[a-z0-9]+`, Keywords: []string{"tk_"}}
	short, allowed, kept := "tk_ab12", "tk_testvalue1", "tk_realvalue12"
	set := newTestSet(t, Options{
		MinLength: 10,
		Replace:   Section{Rulesets: []Ruleset{}, Extra: []Rule{rule}},
		Allow:     Section{Extra: []Rule{{ID: "test-keys", Regex: `tk_test[a-z0-9]*`}}},
	})
	found, misses := set.Inspect("keys " + short + " and " + allowed + " and " + kept)
	if len(found) != 1 || found[0].Value != kept {
		t.Fatalf("found = %+v", found)
	}
	reasons := map[string]Miss{}
	for _, miss := range misses {
		reasons[miss.Value] = miss
	}
	if reasons[short].Reason != MissTooShort || reasons[allowed].Reason != MissAllowed || reasons[allowed].Detail != "extra/test-keys" {
		t.Fatalf("misses = %+v", misses)
	}
	if got := set.Detect("keys " + short + " and " + allowed); len(got) != 0 {
		t.Fatalf("Detect must not report misses: %+v", got)
	}
}
