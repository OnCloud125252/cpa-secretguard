package gateway

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"secretguard/detect"
	"secretguard/notify"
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
	// Rules are the rules of each section.
	Rules RulesConfig `yaml:"rules"`
	// Webhooks get the events of the plugin, such as a broken configuration.
	Webhooks []notify.Webhook `yaml:"webhooks"`
}

// RulesConfig holds the rules by what they do with a value. Replace rules
// replace it with a placeholder. Allow rules keep a value as it is when their
// match covers it. Watch rules only list it in the recent secrets, and run
// only with ShowRecentSecrets.
type RulesConfig struct {
	Replace detect.Section `yaml:"replace"`
	Allow   detect.Section `yaml:"allow"`
	Watch   detect.Section `yaml:"watch"`
}

// removedKeys are keys of earlier versions. The plugin does not read them,
// so settings with them are an error and not rules that silently stop.
var removedKeys = map[string]string{
	"allow":          "rules.allow.extra",
	"disabled_rules": "the disabled list of each ruleset in rules.replace.rulesets",
	"extra_rules":    "rules.replace.extra",
	"watch_rules":    "rules.watch.extra",
}

// Defaults for the settings without a default in another package.
const (
	defaultMemoryLimitMiB    = 256
	defaultRequestTTLSeconds = 3600
)

// Effective is the configuration that the plugin uses, with the defaults in
// place, as the status page shows it.
type Effective struct {
	KeyFile           string `json:"key_file"`
	MaxBodyBytes      int    `json:"max_body_bytes"`
	MinLength         int    `json:"min_length"`
	ScanCacheEntries  int    `json:"scan_cache_entries"`
	MemoryLimitMiB    int    `json:"memory_limit_mib"`
	RequestTTLSeconds int    `json:"request_ttl_seconds"`
	ShowRecentSecrets bool   `json:"show_recent_secrets"`
}

func effective(config Config) Effective {
	positive := func(value, fallback int) int {
		if value > 0 {
			return value
		}
		return fallback
	}
	return Effective{
		KeyFile:           config.KeyFile,
		MaxBodyBytes:      positive(config.MaxBodyBytes, redact.DefaultMaxBodyBytes),
		MinLength:         positive(config.MinLength, redact.DefaultMinLength),
		ScanCacheEntries:  positive(config.ScanCacheEntries, redact.DefaultCacheEntries),
		MemoryLimitMiB:    positive(config.MemoryLimitMiB, defaultMemoryLimitMiB),
		RequestTTLSeconds: positive(config.RequestTTLSeconds, defaultRequestTTLSeconds),
		ShowRecentSecrets: config.ShowRecentSecrets,
	}
}

// setup is a configuration that is ready to use.
type setup struct {
	redactor  *redact.Redactor
	ttl       time.Duration
	effective Effective
	// rules are the replace rules, for the Rules table of the status page.
	rules []detect.RuleInfo
}

func parseConfig(raw []byte) (Config, error) {
	var config Config
	if err := yaml.Unmarshal(raw, &config); err != nil {
		return Config{}, fmt.Errorf("configuration is not valid YAML: %w", err)
	}
	var keys map[string]any
	_ = yaml.Unmarshal(raw, &keys)
	var removed []string
	for key, replacement := range removedKeys {
		if _, ok := keys[key]; ok {
			removed = append(removed, fmt.Sprintf("move %s to %s", key, replacement))
		}
	}
	if len(removed) > 0 {
		slices.Sort(removed)
		return Config{}, fmt.Errorf("the settings use keys that the plugin no longer reads: %s", strings.Join(removed, ", "))
	}
	return config, nil
}

// build makes the redactor of a configuration. It changes nothing outside the
// returned setup, so it can also check a configuration that is not saved yet.
func build(config Config) (setup, error) {
	if err := checkWebhooks(config.Webhooks); err != nil {
		return setup{}, err
	}
	key, err := loadKey(config.KeyFile)
	if err != nil {
		return setup{}, err
	}
	settings := effective(config)
	engine, err := newEngine(config)
	if err != nil {
		return setup{}, err
	}
	var watching *detect.Watch
	if settings.ShowRecentSecrets {
		watching = engine.Watch
	}
	redactor, err := redact.New(redact.Config{
		Key:          key,
		Detector:     engine.Replace,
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
		rules:     engine.Rules,
	}, nil
}

func checkWebhooks(webhooks []notify.Webhook) error {
	problems := notify.CheckAll(webhooks)
	if len(problems) == 0 {
		return nil
	}
	return fmt.Errorf("webhooks.%s: %s", problems[0].Field, problems[0].Message)
}

// usableWebhooks returns the webhooks of raw settings when they are valid,
// also when other settings are broken: the webhooks then tell that the plugin
// blocks every request. ok is false when raw holds no valid webhook list.
func usableWebhooks(raw []byte) (webhooks []notify.Webhook, ok bool) {
	var settings struct {
		Webhooks []notify.Webhook `yaml:"webhooks"`
	}
	if err := yaml.Unmarshal(raw, &settings); err != nil || checkWebhooks(settings.Webhooks) != nil {
		return nil, false
	}
	return settings.Webhooks, true
}

// newEngine compiles the rules of the settings. It also compiles the watch
// rules while the list of recent secrets is off, so a broken watch rule is an
// error at once and not when someone turns the list on.
func newEngine(config Config) (*detect.Engine, error) {
	engine, err := redact.NewEngine(detect.Options{
		MinLength: effective(config).MinLength,
		Replace:   config.Rules.Replace,
		Allow:     config.Rules.Allow,
		Watch:     config.Rules.Watch,
	})
	if err != nil {
		return nil, fmt.Errorf("rules: %w", err)
	}
	return engine, nil
}
