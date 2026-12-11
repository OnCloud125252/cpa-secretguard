package detect

import "regexp"

// privateKeyPattern also matches keys without an END line, because tool output
// is often cut and the gitleaks rule needs the END line. Line breaks can be real
// or escaped (\n) when the key sits in a JSON or code string. Body lines must be
// 16 characters or longer, so prose after a cut key does not join the match.
// Only the line just before an END line can be shorter. A BEGIN line alone is
// not a key: code that parses PEM text often contains one.
var privateKeyPattern = regexp.MustCompile(
	`-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----` +
		`(?:` + pemBreak + `(?:[A-Za-z0-9+/=]{16,}|(?:Proc-Type|DEK-Info): [A-Za-z0-9,-]+))+` +
		`(?:(?:` + pemBreak + `[A-Za-z0-9+/=]{1,15})?` + pemBreak + `-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----)?`)

const pemBreak = `(?:\s|\\r|\\n)+`

// PrivateKey finds PEM private keys, complete or cut.
type PrivateKey struct{}

// Detect returns each private key block in text.
func (PrivateKey) Detect(text string) []Finding {
	matches := privateKeyPattern.FindAllString(text, -1)
	findings := make([]Finding, 0, len(matches))
	for _, match := range matches {
		findings = append(findings, Finding{Rule: "private-key", Value: match})
	}
	return findings
}
