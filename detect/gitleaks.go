package detect

import (
	"fmt"
	"regexp"
	"strings"
	"sync"

	"github.com/rs/zerolog"
	"github.com/spf13/viper"
	gitleaksconfig "github.com/zricethezav/gitleaks/v8/config"
	gitleaksdetect "github.com/zricethezav/gitleaks/v8/detect"
	"github.com/zricethezav/gitleaks/v8/logging"
	gitleaksregexp "github.com/zricethezav/gitleaks/v8/regexp"
)

// Rule is an extra regular-expression rule in gitleaks terms.
type Rule struct {
	ID string `yaml:"id"`
	// Regex must match the whole secret, or capture it in SecretGroup.
	Regex       string `yaml:"regex"`
	SecretGroup int    `yaml:"secret_group"`
	// Keywords are lower-case words that must occur in the text before the
	// regular expression runs. Rules without keywords run on every string.
	Keywords []string `yaml:"keywords"`
	// Entropy drops secrets with a Shannon entropy at or below this value.
	Entropy float64 `yaml:"entropy"`
}

// GitleaksOptions changes the default gitleaks rule set.
type GitleaksOptions struct {
	DisabledRules []string
	ExtraRules    []Rule
}

// Gitleaks runs the gitleaks default rules, plus extra rules.
type Gitleaks struct {
	detector *gitleaksdetect.Detector
}

// gitleaks reads its default configuration through the global viper instance.
var defaultConfigMutex sync.Mutex

// NewGitleaks loads the gitleaks default rules.
func NewGitleaks(options GitleaksOptions) (*Gitleaks, error) {
	logging.Logger = zerolog.Nop()
	config, err := loadDefaultConfig()
	if err != nil {
		return nil, fmt.Errorf("load gitleaks rules: %w", err)
	}
	for _, id := range options.DisabledRules {
		if _, ok := config.Rules[id]; !ok {
			return nil, fmt.Errorf("disabled rule %q does not exist", id)
		}
		delete(config.Rules, id)
		config.OrderedRules = removeString(config.OrderedRules, id)
	}
	for _, rule := range options.ExtraRules {
		if err := addRule(&config, rule); err != nil {
			return nil, err
		}
	}
	config.Keywords = map[string]struct{}{}
	for _, rule := range config.Rules {
		for _, keyword := range rule.Keywords {
			config.Keywords[strings.ToLower(keyword)] = struct{}{}
		}
	}
	return &Gitleaks{detector: gitleaksdetect.NewDetector(config)}, nil
}

func loadDefaultConfig() (gitleaksconfig.Config, error) {
	defaultConfigMutex.Lock()
	defer defaultConfigMutex.Unlock()
	viper.SetConfigType("toml")
	if err := viper.ReadConfig(strings.NewReader(gitleaksconfig.DefaultConfig)); err != nil {
		return gitleaksconfig.Config{}, err
	}
	var viperConfig gitleaksconfig.ViperConfig
	if err := viper.Unmarshal(&viperConfig); err != nil {
		return gitleaksconfig.Config{}, err
	}
	return viperConfig.Translate()
}

func addRule(config *gitleaksconfig.Config, rule Rule) error {
	if rule.ID == "" || rule.Regex == "" {
		return fmt.Errorf("extra rule needs an id and a regex")
	}
	if _, ok := config.Rules[rule.ID]; ok {
		return fmt.Errorf("extra rule %q has the ID of an existing rule", rule.ID)
	}
	// gitleaks.regexp only offers MustCompile. Check the pattern first, so a bad
	// pattern is an error and not a panic.
	if _, err := regexp.Compile(rule.Regex); err != nil {
		return fmt.Errorf("extra rule %q: %w", rule.ID, err)
	}
	compiled := gitleaksregexp.MustCompile(rule.Regex)
	if rule.SecretGroup > compiled.NumSubexp() {
		return fmt.Errorf("extra rule %q: secret_group %d is larger than the number of groups", rule.ID, rule.SecretGroup)
	}
	keywords := make([]string, 0, len(rule.Keywords))
	for _, keyword := range rule.Keywords {
		keywords = append(keywords, strings.ToLower(keyword))
	}
	config.Rules[rule.ID] = gitleaksconfig.Rule{
		RuleID:      rule.ID,
		Description: "extra rule",
		Regex:       compiled,
		SecretGroup: rule.SecretGroup,
		Keywords:    keywords,
		Entropy:     rule.Entropy,
	}
	config.OrderedRules = append(config.OrderedRules, rule.ID)
	return nil
}

func removeString(values []string, remove string) []string {
	out := values[:0]
	for _, value := range values {
		if value != remove {
			out = append(out, value)
		}
	}
	return out
}

// Detect returns the gitleaks findings in text.
func (g *Gitleaks) Detect(text string) []Finding {
	results := g.detector.DetectString(text)
	findings := make([]Finding, 0, len(results))
	for _, result := range results {
		// gitleaks trims newlines from the match. The value must still be an
		// exact substring of text, or it cannot be replaced.
		if result.Secret == "" || !strings.Contains(text, result.Secret) {
			continue
		}
		findings = append(findings, Finding{Rule: result.RuleID, Value: result.Secret})
	}
	return findings
}
