package detect

import "regexp"

// Options configures the default detector set.
type Options struct {
	MinLength     int
	Allow         []string
	DisabledRules []string
	ExtraRules    []Rule
	// Skip keeps matches of this expression, such as placeholders, from being detected.
	Skip *regexp.Regexp
}

// builtinRules close gaps in the gitleaks rules that a replay of real agent
// sessions showed.
var builtinRules = []Rule{
	{
		// OpenAI-compatible services (Moonshot, DeepSeek, LiteLLM, gateways) and
		// Anthropic OAuth tokens use sk- keys that no gitleaks rule covers. The
		// entropy limit keeps words such as "task-list-item" out. The word
		// boundary keeps "disk-" out.
		ID:       "sk-prefixed-key",
		Regex:    `\b(sk-[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]*)`,
		Keywords: []string{"sk-"},
		Entropy:  4,
	},
	{
		// The gitleaks jwt rule needs a quote, space or line end after the token,
		// so it misses tokens in URLs and in JSON followed by a comma.
		ID:       "jwt-any-boundary",
		Regex:    `\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})`,
		Keywords: []string{"eyj"},
	},
	{
		// A password in a connection URL. The entropy limit drops examples such
		// as "password" and "changeme".
		ID:       "url-credentials",
		Regex:    `[A-Za-z][A-Za-z0-9+.-]{1,20}://[^\s:/@"'<>]{1,64}:([^\s/@"'<>]{8,})@`,
		Keywords: []string{"://"},
		Entropy:  3,
	},
}

// NewDefault returns the secret detectors: the gitleaks rules, the built-in
// rules and cut private keys.
func NewDefault(options Options) (*Set, error) {
	rules := append(append([]Rule(nil), builtinRules...), options.ExtraRules...)
	gitleaks, err := NewGitleaks(GitleaksOptions{DisabledRules: options.DisabledRules, ExtraRules: rules})
	if err != nil {
		return nil, err
	}
	return NewSet(SetOptions{MinLength: options.MinLength, Allow: options.Allow, Skip: options.Skip}, gitleaks, PrivateKey{})
}
