package gateway

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"gopkg.in/yaml.v3"
)

// The plugin runs inside the CLIProxyAPI process, so these are the host's
// arguments and working directory. Tests replace them.
var (
	hostArgs    = func() []string { return os.Args }
	hostWorkDir = os.Getwd
)

// loadKey reads the key from keyFile. Without keyFile it uses the plugin's own
// key under the CLIProxyAPI plugin directory and makes one on first use, so a
// plugin installed from the plugin store works at once. Any failure blocks
// requests: the plugin never runs without a key.
func loadKey(keyFile string) ([]byte, error) {
	if strings.TrimSpace(keyFile) != "" {
		return readKey(keyFile)
	}
	path, err := generatedKeyPath()
	if err != nil {
		return nil, fmt.Errorf("key_file is not set, and the plugin cannot find its data directory: %w", err)
	}
	key, err := loadOrCreateKey(path)
	if err != nil {
		return nil, fmt.Errorf("key_file is not set, and the plugin cannot use its own key at %s: %w", path, err)
	}
	return key, nil
}

// generatedKeyPath returns <plugins.dir>/data/secretguard/key. CLIProxyAPI
// loads plugins from copies in a temporary directory, so the path of the
// library does not lead to the plugin directory. The plugin reads plugins.dir
// from the CLIProxyAPI config file instead, as CLIProxyAPI does: a relative
// directory is relative to the working directory.
func generatedKeyPath() (string, error) {
	workDir, err := hostWorkDir()
	if err != nil {
		return "", err
	}
	configPath := hostConfigPath(hostArgs(), workDir)
	raw, err := os.ReadFile(configPath)
	if err != nil {
		return "", fmt.Errorf("cannot read the CLIProxyAPI config %s: %w", configPath, errors.Unwrap(err))
	}
	var host struct {
		Plugins struct {
			Dir string `yaml:"dir"`
		} `yaml:"plugins"`
	}
	if err := yaml.Unmarshal(raw, &host); err != nil {
		return "", fmt.Errorf("the CLIProxyAPI config %s is not valid YAML", configPath)
	}
	dir := strings.TrimSpace(host.Plugins.Dir)
	if dir == "" {
		dir = "plugins"
	}
	if rest, ok := strings.CutPrefix(dir, "~"); ok {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(home, strings.TrimLeft(rest, `/\`))
	}
	if !filepath.IsAbs(dir) {
		dir = filepath.Join(workDir, dir)
	}
	return filepath.Join(dir, "data", Name, "key"), nil
}

// hostConfigPath returns the value of the -config flag, or config.yaml in the
// working directory, as CLIProxyAPI does.
func hostConfigPath(args []string, workDir string) string {
	for i, arg := range args {
		if !strings.HasPrefix(arg, "-") {
			continue
		}
		name, value, hasValue := strings.Cut(strings.TrimLeft(arg, "-"), "=")
		if name != "config" {
			continue
		}
		if !hasValue && i+1 < len(args) {
			value = args[i+1]
		}
		if value = strings.TrimSpace(value); value != "" {
			if !filepath.IsAbs(value) {
				value = filepath.Join(workDir, value)
			}
			return value
		}
	}
	return filepath.Join(workDir, "config.yaml")
}

// loadOrCreateKey reads the key at path, or writes a new one there. The new key
// is written to a temporary file first and then linked into place, so a reader
// never sees a half-written key and two writers cannot both win.
func loadOrCreateKey(path string) ([]byte, error) {
	key, err := readKey(path)
	if err == nil {
		return key, nil
	}
	// Only a missing file is made here. Decide on the error of this read, not on
	// a later check: another caller can make the file in between.
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, errors.Unwrap(err)
	}
	key = make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	temporary, err := os.CreateTemp(filepath.Dir(path), ".key-*")
	if err != nil {
		return nil, errors.Unwrap(err)
	}
	defer os.Remove(temporary.Name())
	if err := temporary.Chmod(0o600); err != nil {
		temporary.Close()
		return nil, err
	}
	if _, err := temporary.WriteString(hex.EncodeToString(key) + "\n"); err != nil {
		temporary.Close()
		return nil, err
	}
	if err := temporary.Sync(); err != nil {
		temporary.Close()
		return nil, err
	}
	if err := temporary.Close(); err != nil {
		return nil, err
	}
	if err := os.Link(temporary.Name(), path); err != nil {
		if errors.Is(err, os.ErrExist) {
			return readKey(path)
		}
		return nil, errors.Unwrap(err)
	}
	return key, nil
}
