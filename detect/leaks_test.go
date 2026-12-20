package detect

import (
	"regexp"
	"slices"
	"testing"

	"secretguard/internal/fake"
)

// The forms of secrets that went to a model API unchanged in real sessions.
// The values are fake, the text around them has the real form.
func TestLeakedForms(t *testing.T) {
	google := fake.GoogleOAuthClientSecret(1)
	hex64 := fake.Hex(2, 64)
	password := "app_" + fake.Random(3, 10) + "DEVOPS!"
	ownToken := fake.Random(4, 8) + "own-" + fake.Random(5, 20)
	useToken := fake.Random(6, 8) + "use-" + fake.Random(7, 20)
	urlToken := fake.Random(8, 32)
	// The gitleaks rule drops this value for its stopword admin, and its
	// digits inside make it no name in camel case.
	camelToken := "Kq7" + "Admin4" + "Zr9Wp2Lm5"
	wordPassword := "password" + "123!"
	cases := map[string]struct{ text, want string }{
		"env line continuation":        {"docker run \\\n  -e TF_VAR_google_oauth_client_secret=" + google + "\\\n  -e NEXT=1", google},
		"line continuation at end":     {"OUTLINE_GOOGLE_CLIENT_SECRET=" + google + "\\", google},
		"hex secret line continuation": {"  -e ATT_RO_SECRET=" + hex64 + "\\\n  -e ATT_RW_SECRET=x", hex64},
		"password with symbols":        {"OPENSEARCH_PASSWORD=" + password, password},
		"password in JSON":             {`{"user": "writer", "password": "` + password + `"}`, password},
		"password with a word":         {"DB_PASSWORD=" + wordPassword, wordPassword},
		"token in camel case":          {"api_key=" + camelToken, camelToken},
		"stopword own-":                {"token=" + ownToken, ownToken},
		"stopword use-":                {"complete_token=" + useToken, useToken},
		"percent-encoded URL":          {"https://app.test/confirm?next=%2Fdone%3Ftoken%3D" + urlToken + "%26mode%3Demail", urlToken},
		"query parameter":              {"https://app.test/confirm?token=" + urlToken + "&mode=email", urlToken},
		"escaped JSON":                 {`{\"installed\":{\"client_id\":\"x\",\"client_secret\":\"` + hex64 + `\"}}`, hex64},
		"escaped JSON twice":           {`{\\\"secret\\\":\\\"` + urlToken + `\\\"}`, urlToken},
		"JSON unicode escape":          {`{"url":"https://app.test/cb?a=1\u0026token=` + urlToken + `\u0026b=2"}`, urlToken},
		"bare Google secret":           {"use this one: " + google + " for the login", google},
		"hex secret in a table":        {"| Secret Access Key | " + hex64 + " |", hex64},
		"hex secret in Markdown":       {"**Secret Access Key**: `" + hex64 + "`", hex64},
		"hex secret on the next line":  {"Secret Access Key\n" + hex64, hex64},
	}
	set := newTestSet(t, Options{})
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			if found := values(set.Detect(test.text)); !slices.Contains(found, test.want) {
				t.Fatalf("want %q, got %q", test.want, found)
			}
		})
	}
}

func TestNoFindingsInCommonText(t *testing.T) {
	cases := map[string]string{
		"password variable":        "password = userInput",
		"password template":        "DB_PASSWORD=${DB_PASSWORD}",
		"password reference":       "password: settings.database.password",
		"password mask":            `{"password": "********"}`,
		"password type":            `{"password": "string"}`,
		"password number":          "PASSWORD_MIN_LENGTH=12345678",
		"password file":            "PASSWORD_FILE=/run/secrets/db_password",
		"password URL":             "password_reset_url: https://app.test/reset-1",
		"key on the line before":   "password:\n  username: admin_user1",
		"working directory":        "PWD=/Users/someone/project-2\nOLDPWD=/tmp/build-1",
		"hash without a name":      "sha256: " + fake.Hex(9, 64),
		"API version":              "api_version=2024-10-01",
		"placeholder":              "token=[[SECRET_ABCDEFGH]]",
		"escaped quotes in prose":  `say \"hello world\" to everyone`,
		"percent sign":             "load is 50%3 of 100%",
		"letters after password":   "the password field is required",
		"Windows path with escape": `C:\\Users\\token\\new-folder`,
		"example password":         `{"username":"admin","password":"your-password"}`,
		"password with dashes":     "password: change-me",
		"password expression":      `"DB_PASSWORD="+password+"\n"`,
		"password in prose":        "Apple Passwords : r/iCloud",
		"script with an env value": `"dev:api": "NODE_ENV=development node server.js"`,
		"names in camel case":      "const { shellTokenSha256, routerTokenSha256 } = getApiConfig()\nkey: artifacts.routerTokenSha256",
		"cache key":                `"prompt_cache_key": "shared-workflow-v1"`,
		"URL after a name":         "u=http://cli-proxy-api:8317/v0/management/config",
		"negated expression":       "onePasswordFrame: !!document.querySelector('x'),\nprimaryLogin: !body.challengeToken,",
		"grep line number":         "test/teacher-password-alerts.test.mjs:51:rejects(changePassword())",
		"password setting":         "-c password_encryption=scram-sha-256",
		"cut example":              "SMTP_" + "PASSWORD=" + "re_123...",
		"dotted name":              "const secret = process.env.PAGES_S3_SECRET_ACCESS_KEY ?? \"\"",
		"captcha site key":         "turnstile.render(host, {sitekey: '0x4AAAAAAA" + fake.Random(13, 14) + "'})\nSite key: 0x4AAAAAAA" + fake.Random(14, 14),
	}
	set := newTestSet(t, Options{Skip: regexp.MustCompile(`\[\[SECRET_[A-Z2-7]{8}\]\]`)})
	for name, text := range cases {
		t.Run(name, func(t *testing.T) {
			if found := set.Detect(text); len(found) != 0 {
				t.Fatalf("false findings: %v", found)
			}
		})
	}
}

func TestDecodedViewValueMustBeInText(t *testing.T) {
	// The decoded text joins the two halves into one token, which is not in
	// the text and so cannot be replaced.
	first, second := fake.Random(10, 12), fake.Random(11, 12)
	text := "token=" + first + `\u0041` + second
	set := newTestSet(t, Options{Replace: Section{Rulesets: []Ruleset{}, Extra: []Rule{{ID: "any", Regex: `token=([A-Za-z0-9]{20,})`, SecretGroup: 1}}}})
	if found := set.Detect(text); len(found) != 0 {
		t.Fatalf("a value of the decoded text only: %v", found)
	}
}

func TestDecodedViewAllowRule(t *testing.T) {
	value := fake.Random(12, 24)
	text := `{\"fixture_token\":\"` + value + `\"}`
	replace := Section{Rulesets: []Ruleset{}, Extra: []Rule{{ID: "any", Regex: `token":"([A-Za-z0-9]{20,})"`, SecretGroup: 1}}}
	if found := values(newTestSet(t, Options{Replace: replace}).Detect(text)); !slices.Equal(found, []string{value}) {
		t.Fatalf("the replace rule must find the value in the decoded text: %q", found)
	}
	allow := Section{Extra: []Rule{{ID: "fixture", Regex: `"fixture_token":"[A-Za-z0-9]+"`}}}
	if found := newTestSet(t, Options{Replace: replace, Allow: allow}).Detect(text); len(found) != 0 {
		t.Fatalf("the allow rule must also see the decoded text: %v", found)
	}
}

func TestDecoded(t *testing.T) {
	cases := map[string]string{
		`a=1\` + "\n" + `b=2`:   "a=1\nb=2",
		`{\"k\":\"v\"}`:         `{"k":"v"}`,
		`{\\\"k\\\":\\\"v\\\"}`: `{"k":"v"}`,
		`x\ny\tz\/w`:            "x\ny\tz/w",
		`a\u0026b\u003dc`:       "a&b=c",
		`p%3Dq%26r%2Fs`:         "p=q&r/s",
		`end\`:                  "end",
		`keep \d and %E2%82%AC`: `keep \d and %E2%82%AC`,
		"no escapes":            "no escapes",
	}
	for input, want := range cases {
		got := decoded(input)
		if got == "" {
			got = input
		}
		if got != want {
			t.Errorf("decoded(%q) = %q, want %q", input, got, want)
		}
	}
	if len(views("plain text")) != 1 || len(views(`a\"b`)) != 2 {
		t.Fatal("views must add the decoded text only when it differs")
	}
}
