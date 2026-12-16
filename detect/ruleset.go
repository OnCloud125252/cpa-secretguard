package detect

import (
	"embed"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/rs/zerolog"
	"github.com/spf13/viper"
	gitleaksconfig "github.com/zricethezav/gitleaks/v8/config"
	"github.com/zricethezav/gitleaks/v8/logging"
	gitleaksregexp "github.com/zricethezav/gitleaks/v8/regexp"
)

func init() {
	logging.Logger = zerolog.Nop()
}

// Section is one kind of rules: the rules that replace, allow, or watch
// values. Its rulesets are gitleaks configurations, and its extra rules are
// single rules in gitleaks terms.
type Section struct {
	// Rulesets is nil for the default rulesets of the section, see
	// DefaultReplace and DefaultWatch. An empty list has no rulesets.
	Rulesets []Ruleset `yaml:"rulesets" json:"rulesets"`
	Extra    []Rule    `yaml:"extra" json:"extra"`
}

// Ruleset is a gitleaks configuration in TOML, with the rules of it that the
// settings turn off.
type Ruleset struct {
	// Name is part of the key of each rule: <name>/<rule ID>.
	Name string `yaml:"name" json:"name"`
	// TOML is the configuration. A ruleset with a bundled name and no TOML
	// uses the bundled configuration, see Bundled.
	TOML string `yaml:"toml,omitempty" json:"toml,omitempty"`
	// Disabled lists rule IDs of the configuration, without the name.
	Disabled []string `yaml:"disabled,omitempty" json:"disabled,omitempty"`
}

// Rule is an extra regular-expression rule in gitleaks terms.
type Rule struct {
	ID string `yaml:"id" json:"id"`
	// Regex must match the whole secret, or capture it in SecretGroup.
	Regex       string `yaml:"regex" json:"regex"`
	SecretGroup int    `yaml:"secret_group" json:"secret_group,omitempty"`
	// Keywords are lower-case words that must occur in the text before the
	// regular expression runs. Rules without keywords run on every string.
	Keywords []string `yaml:"keywords" json:"keywords,omitempty"`
	// Entropy drops secrets with a Shannon entropy at or below this value.
	Entropy float64 `yaml:"entropy" json:"entropy,omitempty"`
}

// The rulesets that come with the plugin.
const (
	// BundledGitleaks is the default configuration of the gitleaks version
	// that the plugin is built with.
	BundledGitleaks = "gitleaks"
	// BundledSecretguard closes gaps of the gitleaks rules.
	BundledSecretguard = "secretguard"
	// BundledWatch finds values that the secret rules miss.
	BundledWatch = "secretguard-watch"
)

// BundledNames lists the bundled rulesets.
var BundledNames = []string{BundledGitleaks, BundledSecretguard, BundledWatch}

// ExtraRuleset is the name in the keys of extra rules: extra/<rule ID>. No
// ruleset can have it.
const ExtraRuleset = "extra"

// MaxRulesetBytes limits the TOML of one ruleset. The bundled gitleaks
// configuration has about 100 KiB.
const MaxRulesetBytes = 1 << 20

// DefaultReplace returns the rulesets that replace values when the settings
// name none.
func DefaultReplace() []Ruleset {
	return []Ruleset{{Name: BundledGitleaks}, {Name: BundledSecretguard}}
}

// DefaultWatch returns the rulesets that watch values when the settings name
// none.
func DefaultWatch() []Ruleset {
	return []Ruleset{{Name: BundledWatch}}
}

//go:embed rulesets/*.toml
var bundledFiles embed.FS

// Bundled returns the TOML of a bundled ruleset.
func Bundled(name string) (string, bool) {
	if name == BundledGitleaks {
		return gitleaksconfig.DefaultConfig, true
	}
	if !slices.Contains(BundledNames, name) {
		return "", false
	}
	data, err := bundledFiles.ReadFile("rulesets/" + name + ".toml")
	if err != nil {
		return "", false
	}
	return string(data), true
}

// The bundled rulesets do not change, so each is parsed once.
var bundledParsed = func() map[string]func() (parsedRuleset, error) {
	parsed := map[string]func() (parsedRuleset, error){}
	for _, name := range BundledNames {
		parsed[name] = sync.OnceValues(func() (parsedRuleset, error) {
			text, _ := Bundled(name)
			return parseTOML(text)
		})
	}
	return parsed
}()

var rulesetName = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

// CheckRulesetName reports a problem with the name of a ruleset.
func CheckRulesetName(name string) error {
	switch {
	case name == "":
		return fmt.Errorf("needs a name")
	case name == ExtraRuleset:
		return fmt.Errorf("the name %q is for the extra rules", ExtraRuleset)
	case !rulesetName.MatchString(name):
		return fmt.Errorf("the name must start with a small letter or a digit, and have only small letters, digits, dots, dashes, and underscores, up to 64")
	}
	return nil
}

// RuleIDs returns the IDs of the rules of a ruleset, in the order of its
// TOML. An error says what is wrong with the TOML.
func RuleIDs(ruleset Ruleset) ([]string, error) {
	parsed, err := parseRuleset(ruleset)
	if err != nil {
		return nil, err
	}
	ids := make([]string, len(parsed.rules))
	for index, rule := range parsed.rules {
		ids[index] = rule.RuleID
	}
	return ids, nil
}

// parsedRuleset is a gitleaks configuration. The allowlists of the whole
// configuration are apart, so they can join each rule when rulesets are
// merged.
type parsedRuleset struct {
	rules      []gitleaksconfig.Rule
	allowlists []*gitleaksconfig.Allowlist
}

func parseRuleset(ruleset Ruleset) (parsedRuleset, error) {
	if strings.TrimSpace(ruleset.TOML) != "" {
		return parseTOML(ruleset.TOML)
	}
	if parse, ok := bundledParsed[ruleset.Name]; ok {
		return parse()
	}
	return parsedRuleset{}, fmt.Errorf("needs the TOML of its rules: only %s come with the plugin", strings.Join(BundledNames, ", "))
}

func parseTOML(text string) (result parsedRuleset, err error) {
	if len(text) > MaxRulesetBytes {
		return parsedRuleset{}, fmt.Errorf("the TOML is longer than %d KiB", MaxRulesetBytes>>10)
	}
	reader := viper.New()
	reader.SetConfigType("toml")
	if err := reader.ReadConfig(strings.NewReader(text)); err != nil {
		return parsedRuleset{}, fmt.Errorf("the TOML is not valid: %w", err)
	}
	var raw gitleaksconfig.ViperConfig
	if err := reader.Unmarshal(&raw); err != nil {
		return parsedRuleset{}, fmt.Errorf("the TOML is not a gitleaks configuration: %w", err)
	}
	if raw.Extend.UseDefault || raw.Extend.Path != "" || raw.Extend.URL != "" || len(raw.Extend.DisabledRules) > 0 {
		return parsedRuleset{}, fmt.Errorf("[extend] is not supported: add the other configuration as its own ruleset, and turn rules off in its list")
	}
	if len(raw.Rules) == 0 {
		return parsedRuleset{}, fmt.Errorf("the TOML has no [[rules]]")
	}
	// gitleaks compiles with MustCompile. A check first names the rule of a
	// bad pattern, and the recover catches the patterns of allowlists.
	seen := map[string]bool{}
	for _, rule := range raw.Rules {
		if seen[rule.ID] {
			return parsedRuleset{}, fmt.Errorf("two rules have the ID %q", rule.ID)
		}
		seen[rule.ID] = true
		for field, pattern := range map[string]string{"regex": rule.Regex, "path": rule.Path} {
			if _, err := regexp.Compile(pattern); err != nil {
				return parsedRuleset{}, fmt.Errorf("rule %q: %s: %w", rule.ID, field, err)
			}
		}
	}
	defer func() {
		if recovered := recover(); recovered != nil {
			result, err = parsedRuleset{}, fmt.Errorf("the TOML is not a valid gitleaks configuration: %v", recovered)
		}
	}()
	config, err := raw.Translate()
	if err != nil {
		return parsedRuleset{}, fmt.Errorf("the TOML is not a valid gitleaks configuration: %w", err)
	}
	result.allowlists = config.Allowlists
	for _, id := range config.OrderedRules {
		result.rules = append(result.rules, config.Rules[id])
	}
	return result, nil
}

// keyed returns a rule of a ruleset under the key <ruleset>/<ID>, with the
// allowlists of the whole ruleset. A rule that needs other rules of the
// ruleset names them by key too.
func keyed(ruleset string, rule gitleaksconfig.Rule, allowlists []*gitleaksconfig.Allowlist) gitleaksconfig.Rule {
	rule.RuleID = RuleKey(ruleset, rule.RuleID)
	rule.Allowlists = append(slices.Clone(rule.Allowlists), allowlists...)
	if len(rule.RequiredRules) > 0 {
		required := make([]*gitleaksconfig.Required, len(rule.RequiredRules))
		for index, item := range rule.RequiredRules {
			copied := *item
			copied.RuleID = RuleKey(ruleset, item.RuleID)
			required[index] = &copied
		}
		rule.RequiredRules = required
	}
	return rule
}

// RuleKey names a rule across rulesets.
func RuleKey(ruleset, id string) string {
	return ruleset + "/" + id
}

// extraRule returns an extra rule in gitleaks terms. Call CheckRule first.
func extraRule(rule Rule) gitleaksconfig.Rule {
	keywords := make([]string, 0, len(rule.Keywords))
	for _, keyword := range rule.Keywords {
		keywords = append(keywords, strings.ToLower(keyword))
	}
	return gitleaksconfig.Rule{
		RuleID:      RuleKey(ExtraRuleset, rule.ID),
		Description: "extra rule",
		Regex:       gitleaksregexp.MustCompile(rule.Regex),
		SecretGroup: rule.SecretGroup,
		Keywords:    keywords,
		Entropy:     rule.Entropy,
	}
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
	if strings.Contains(rule.ID, "/") {
		return fail("id", "an id cannot have a slash")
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
