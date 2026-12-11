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

// NewDefault returns the secret detectors: the gitleaks rules and cut private keys.
func NewDefault(options Options) (*Set, error) {
	gitleaks, err := NewGitleaks(GitleaksOptions{DisabledRules: options.DisabledRules, ExtraRules: options.ExtraRules})
	if err != nil {
		return nil, err
	}
	return NewSet(SetOptions{MinLength: options.MinLength, Allow: options.Allow, Skip: options.Skip}, gitleaks, PrivateKey{})
}
