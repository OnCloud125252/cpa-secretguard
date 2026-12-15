# Changelog

All releases of cpa-secretguard are in this file.
The newest release is at the top.

## [0.3.0] - 2026-12-15

### Added

- When `key_file` is not set, the plugin makes its own placeholder key at `<plugins.dir>/data/secretguard/key` with mode 0600, and uses it after each restart.
  A plugin that you install from the CLIProxyAPI plugin store works without more setup.
- Each release has `secretguard_<version>_linux_amd64.zip` and `checksums.txt`, the format of the CLIProxyAPI plugin store.

### Changed

- When the plugin has no key, the error message says why: the key file cannot be read, or the plugin cannot make its own key.

### Removed

- Releases no longer have the `secretguard-v<version>.so` and `SHA256SUMS` assets.
  Use the zip file.

### Docs

- The README explains how to install from a release, and when to use your own key.

## [0.2.0] - 2026-12-15

### Changed

- The plugin needs CLIProxyAPI v8.1.27 or later.
  An older CLIProxyAPI rejects the plugin and sends requests without it.
- CLIProxyAPI no longer sends the request bodies to the response hooks of the plugin.
  In tests with a 32 MiB request, the memory that the plugin adds dropped by 65% to 85%.

## [0.1.0] - 2026-12-12

### Added

- The plugin replaces secrets in model API requests with placeholders such as `[[SECRET_V667VIXE]]`, and puts the values back in answers and tool calls.
- Detection uses the default gitleaks rules, 3 built-in rules, and a detector for PEM private keys that also finds cut keys.
- A placeholder is an HMAC-SHA256 of the caller and the value, so it stays the same in every request and after a restart.
- Streamed answers are restored also when a placeholder is split across chunks.
- When the plugin cannot check a JSON request, it blocks the request with an error in the API format of the client.
- The settings `key_file`, `max_body_bytes`, `min_length`, `allow`, `disabled_rules`, `extra_rules`, `scan_cache_entries`, `memory_limit_mib`, and `request_ttl_seconds`.

[0.3.0]: https://github.com/OnCloud125252/cpa-secretguard/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/OnCloud125252/cpa-secretguard/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/OnCloud125252/cpa-secretguard/releases/tag/v0.1.0
