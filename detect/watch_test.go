package detect

import (
	"testing"

	"secretguard/internal/fake"
)

func detectWatch(t *testing.T, options WatchOptions, text string) map[string]Miss {
	t.Helper()
	watch, err := NewWatch(options)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]Miss{}
	for _, miss := range watch.Detect(text) {
		found[miss.Value] = miss
	}
	return found
}

func TestWatchAssignment(t *testing.T) {
	password := "Tr0ub4dor&3x"
	found := detectWatch(t, WatchOptions{}, "DB_PASSWORD="+password+"\nAPI_TOKEN=${API_TOKEN}\npassword: changeme\nconfig.api_key = settings.api_key")
	if found[password].Rule != WatchAssignment || found[password].Reason != MissWatch {
		t.Fatalf("the password is not found: %+v", found)
	}
	if len(found) != 1 {
		t.Fatalf("references and examples must not count: %+v", found)
	}
}

func TestWatchHighEntropy(t *testing.T) {
	token := fake.Random(3, 32)
	text := "deploy " + token + " sha 3f786850e387550fdab836ed7e6dc881de23001b id 0b6e1c52-2f3a-4c8e-9d1e-5a7b3c9d2e1f name ThisIsAVeryLongFunctionName"
	found := detectWatch(t, WatchOptions{}, text)
	if found[token].Rule != WatchHighEntropy {
		t.Fatalf("the token is not found: %+v", found)
	}
	if len(found) != 1 {
		t.Fatalf("hashes, UUIDs and names must not count: %+v", found)
	}
}

func TestWatchRunsTheRulesThatAreOff(t *testing.T) {
	token := fake.GitHubToken(4)
	found := detectWatch(t, WatchOptions{DisabledRules: []string{"github-pat"}}, "token "+token)
	if found[token].Reason != MissRuleOff || found[token].Rule != "github-pat" {
		t.Fatalf("found = %+v", found)
	}
	if found := detectWatch(t, WatchOptions{}, "token "+token); found[token].Rule == "github-pat" {
		t.Fatal("a rule that is on must not run in the watch")
	}
}

func TestWatchUserRulesAndAllow(t *testing.T) {
	rule := Rule{ID: "my-watch", Regex: `\bzz_([a-z]{6,})\b`, SecretGroup: 1}
	found := detectWatch(t, WatchOptions{Rules: []Rule{rule}, Allow: []string{"allowedvalue"}}, "zz_hidevalue zz_allowedvalue")
	if found["hidevalue"].Rule != "my-watch" || found["hidevalue"].Reason != MissWatch {
		t.Fatalf("found = %+v", found)
	}
	if _, ok := found["allowedvalue"]; ok {
		t.Fatal("an allowed value must not count")
	}
	if _, err := NewWatch(WatchOptions{Rules: []Rule{{ID: WatchHighEntropy, Regex: "a"}}}); err == nil {
		t.Fatal("a watch rule with a built-in ID must fail")
	}
}

func TestInspectReportsDroppedValues(t *testing.T) {
	rule := Rule{ID: "tk", Regex: `\btk_[a-z0-9]+`, Keywords: []string{"tk_"}}
	short, allowed, kept := "tk_ab12", "tk_testvalue1", "tk_realvalue12"
	set, err := NewDefault(Options{MinLength: 10, Allow: []string{`tk_test[a-z0-9]*`}, ExtraRules: []Rule{rule}})
	if err != nil {
		t.Fatal(err)
	}
	found, misses := set.Inspect("keys " + short + " and " + allowed + " and " + kept)
	if len(found) != 1 || found[0].Value != kept {
		t.Fatalf("found = %+v", found)
	}
	reasons := map[string]Miss{}
	for _, miss := range misses {
		reasons[miss.Value] = miss
	}
	if reasons[short].Reason != MissTooShort || reasons[allowed].Reason != MissAllowed || reasons[allowed].Detail != `tk_test[a-z0-9]*` {
		t.Fatalf("misses = %+v", misses)
	}
	if got := set.Detect("keys " + short + " and " + allowed); len(got) != 0 {
		t.Fatalf("Detect must not report misses: %+v", got)
	}
}
