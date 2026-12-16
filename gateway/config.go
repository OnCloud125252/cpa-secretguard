package gateway

import (
	"fmt"
	"time"

	"gopkg.in/yaml.v3"

	"secretguard/detect"
	"secretguard/redact"
)

// Config is the plugin configuration under plugins.configs.secretguard.
type Config struct {
	// KeyFile holds the placeholder key as hex, 64 characters or more. Mount it
	// as a file. An environment variable would show in /proc and child processes.
	// Without it, the plugin makes its own key under the CLIProxyAPI plugin
	// directory, see loadKey.
	KeyFile string `yaml:"key_file"`
	// MaxBodyBytes defaults to redact.DefaultMaxBodyBytes.
	MaxBodyBytes int `yaml:"max_body_bytes"`
	// MinLength drops shorter findings. It defaults to redact.DefaultMinLength.
	MinLength int `yaml:"min_length"`
	// Allow lists regular expressions for values that are never replaced.
	Allow []string `yaml:"allow"`
	// DisabledRules lists gitleaks or built-in rule IDs to turn off.
	DisabledRules []string `yaml:"disabled_rules"`
	// ExtraRules adds rules in gitleaks terms.
	ExtraRules []detect.Rule `yaml:"extra_rules"`
	// ScanCacheEntries is the number of string values whose scan result is kept.
	ScanCacheEntries int `yaml:"scan_cache_entries"`
	// MemoryLimitMiB is a soft limit for the plugin's own Go heap. Above it the
	// plugin collects garbage more often.
	MemoryLimitMiB int `yaml:"memory_limit_mib"`
	// RequestTTLSeconds drops the mapping of a request that has seen no hook for
	// this long and got no completion.
	RequestTTLSeconds int `yaml:"request_ttl_seconds"`
	// ShowRecentSecrets keeps a list of the recent secrets, with only their
	// first and last characters, in memory for the status page.
	ShowRecentSecrets bool `yaml:"show_recent_secrets"`
	// WatchRules are rules in gitleaks terms whose values are listed in the
	// recent secrets but never replaced. They run only with ShowRecentSecrets.
	WatchRules []detect.Rule `yaml:"watch_rules"`
}

// Defaults for the settings without a default in another package.
const (
	defaultMemoryLimitMiB    = 256
	defaultRequestTTLSeconds = 3600
)

// Effective is the configuration that the plugin uses, with the defaults in
// place, as the status page shows it.
type Effective struct {
	KeyFile           string        `json:"key_file"`
	MaxBodyBytes      int           `json:"max_body_bytes"`
	MinLength         int           `json:"min_length"`
	ScanCacheEntries  int           `json:"scan_cache_entries"`
	MemoryLimitMiB    int           `json:"memory_limit_mib"`
	RequestTTLSeconds int           `json:"request_ttl_seconds"`
	ShowRecentSecrets bool          `json:"show_recent_secrets"`
	Allow             []string      `json:"allow"`
	DisabledRules     []string      `json:"disabled_rules"`
	ExtraRules        []detect.Rule `json:"extra_rules"`
	WatchRules        []detect.Rule `json:"watch_rules"`
}

func effective(config Config) Effective {
	positive := func(value, fallback int) int {
		if value > 0 {
			return value
		}
		return fallback
	}
	nonNil := func(values []string) []string {
		if values == nil {
			return []string{}
		}
		return values
	}
	rulesOrEmpty := func(rules []detect.Rule) []detect.Rule {
		if rules == nil {
			return []detect.Rule{}
		}
		return rules
	}
	return Effective{
		KeyFile:           config.KeyFile,
		MaxBodyBytes:      positive(config.MaxBodyBytes, redact.DefaultMaxBodyBytes),
		MinLength:         positive(config.MinLength, redact.DefaultMinLength),
		ScanCacheEntries:  positive(config.ScanCacheEntries, redact.DefaultCacheEntries),
		MemoryLimitMiB:    positive(config.MemoryLimitMiB, defaultMemoryLimitMiB),
		RequestTTLSeconds: positive(config.RequestTTLSeconds, defaultRequestTTLSeconds),
		ShowRecentSecrets: config.ShowRecentSecrets,
		Allow:             nonNil(config.Allow),
		DisabledRules:     nonNil(config.DisabledRules),
		ExtraRules:        rulesOrEmpty(config.ExtraRules),
		WatchRules:        rulesOrEmpty(config.WatchRules),
	}
}

// setup is a configuration that is ready to use.
type setup struct {
	redactor  *redact.Redactor
	ttl       time.Duration
	effective Effective
}

func parseConfig(raw []byte) (Config, error) {
	var config Config
	if err := yaml.Unmarshal(raw, &config); err != nil {
		return Config{}, fmt.Errorf("configuration is not valid YAML: %w", err)
	}
	return config, nil
}

// build makes the redactor of a configuration. It changes nothing outside the
// returned setup, so it can also check a configuration that is not saved yet.
func build(config Config) (setup, error) {
	key, err := loadKey(config.KeyFile)
	if err != nil {
		return setup{}, err
	}
	settings := effective(config)
	detector, err := redact.NewDetector(detect.Options{
		MinLength:     settings.MinLength,
		Allow:         settings.Allow,
		DisabledRules: settings.DisabledRules,
		ExtraRules:    settings.ExtraRules,
	})
	if err != nil {
		return setup{}, fmt.Errorf("detector configuration: %w", err)
	}
	watch, err := newWatch(settings)
	if err != nil {
		return setup{}, err
	}
	var watching *detect.Watch
	if settings.ShowRecentSecrets {
		watching = watch
	}
	redactor, err := redact.New(redact.Config{
		Key:          key,
		Detector:     detector,
		MaxBodyBytes: settings.MaxBodyBytes,
		CacheEntries: settings.ScanCacheEntries,
		Watch:        watching,
	})
	if err != nil {
		return setup{}, err
	}
	return setup{
		redactor:  redactor,
		ttl:       time.Duration(settings.RequestTTLSeconds) * time.Second,
		effective: settings,
	}, nil
}

// newWatch makes the watch detector of the settings. build makes it also when
// the list of recent secrets is off, so a broken watch rule is an error at
// once and not when someone turns the list on.
func newWatch(settings Effective) (*detect.Watch, error) {
	watch, err := detect.NewWatch(detect.WatchOptions{
		DisabledRules: settings.DisabledRules,
		Rules:         settings.WatchRules,
		Allow:         settings.Allow,
		Skip:          redact.PlaceholderPattern,
	})
	if err != nil {
		return nil, fmt.Errorf("watch rules: %w", err)
	}
	return watch, nil
}
