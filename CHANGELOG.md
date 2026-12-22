# Changelog

All releases of SecretGuard are in this file.
The newest release is at the top.

## [1.1.1] - 2026-12-22

### Added

- The management center shows the SecretGuard icon in the list of installed plugins and next to the dashboard in the sidebar.
  Before, it showed the default plugin icon.

## [1.1.0] - 2026-12-22

### Added

- The `show_masked_values` setting of a webhook, off by default, and its **Send masked values** switch on the Webhooks card.
  A webhook with it gets the first and last characters of each value in `secrets_sent_unchanged` and `values_not_replaced`, as Recent secrets shows them, and the length of the value.
  The event details have them in `masked`, with `head`, `tail`, and `length`.
  Turn it on only for a channel that only you can read: the service of the webhook stores each message.
- The dashboard checks the CLIProxyAPI plugin store for a new SecretGuard release when it opens.
  When there is one, the header shows it next to the version.
  Select it to open the plugins page of the management center, where you update the plugin.

### Changed

- The dashboard has no **Sign out** button.
  To enter another management key, close the browser tab and open the dashboard again.
- **Refresh** and the language menu are now next to the version in the dashboard header.
  Before, the buttons of the management center covered them.

### Fixed

- A `values_not_replaced` message names each value by a short ID, such as `ID ABCD2345`, and after its key name when it has one.
  Before, a value without a key name showed as `Value`, so the rows of one message looked the same.
  - The event details have the ID in `id`.
  - Search the ID in Recent secrets to find the value. The search also takes the `ID ABCD2345` form of the message.
  - Recent secrets shows the ID of each value that was not replaced, under None in the Placeholder column.
- A value that you marked as not secret in Recent secrets no longer sends `values_not_replaced`.
- The status badge in the dashboard header is aligned with the name and the version.
  Before, it was 4 pixels lower.

## [1.0.0] - 2026-12-21

### Before you upgrade

**Back up your configuration first.**
Version 1.0.0 blocks every request if `plugins.configs.secretguard` still contains `allow`, `disabled_rules`, or `extra_rules` at the top level.
If you use any of these keys, prepare a copy of your configuration for 1.0.0:

- `allow`: Convert each pattern to a rule with a unique `id` and a `regex` under `rules.allow.extra`.
- `disabled_rules`: Put each rule ID in the `disabled` list of its ruleset under `rules.replace.rulesets`.
  List both `gitleaks` and `secretguard` to keep both sets active.
- `extra_rules`: Move the list to `rules.replace.extra`.

Check the [rules example](https://github.com/OnCloud125252/cpa-secretguard/blob/v1.0.0/README.md#rules) and test the new configuration before you switch production traffic.
To roll back, reinstall v0.5.0 and restore your backup.
Reinstalling the plugin alone does not restore your settings.

### Added

- The `webhooks` setting sends the events of the plugin to Discord, Slack, or your own endpoint as JSON.
  The events are `protection_lost`, `protection_restored`, `secrets_sent_unchanged`, `values_not_replaced`, `requests_blocked`, `plugin_stopped`, `memory_high`, and `memory_normal`.
  - The plugin sends a change of state once, and collects the events that come in numbers for one minute in one message.
  - A message holds rule IDs, placeholders, and counts, never a secret.
  - Each webhook has its own queue, and the plugin tries a message again 3 times. A webhook never holds up a request.
  - The Settings tab has a Webhooks card with a test message, and the Details card shows the deliveries of each webhook. The status page shows only the host of each URL.

- The `show_recent_secrets` setting, off by default.
  When it is on, the status page lists the secrets since the list started with their first and last characters, the rule, the placeholder, and the number of requests.
  A row stays until you forget it or CLIProxyAPI restarts. The list keeps at most 100 secrets sent unchanged, 300 replaced secrets, and 100 values that were not replaced, and drops the row of a full kind seen least recently. The card tells how many rows each kind dropped.
  - Search by placeholder to find the value behind `[[SECRET_<ID>]]`.
  - Turn off the rule of a false detection from its row.
  - Secrets that went to the model API unchanged in a signed field are marked, with an alert to rotate them, and stay in the list until you forget them.
    The mark names the fields that held the secret, such as `thinking` or `reasoning_content`, and explains why the plugin cannot change them.
  - The list is in the plugin memory only. It is cleared when the setting is off, when the settings break, and when CLIProxyAPI restarts.
- The trends and the rule counts keep one point per minute for the last 48 hours, and one point per hour for the last 30 days. Both have 48 h, 7 d, and 30 d ranges.
  The page asks the status only for the history that it shows, with `?range=<seconds>`. A range above 48 hours also returns `hourly_history`.
- While the list of recent secrets is on, the plugin also lists values that no rule replaced, as **Not replaced**, so you can see what the rules miss:
  values of replace rules that are turned off, values that `min_length` lets through, values after key names such as `DB_PASSWORD=`, long random strings, and values of your own watch rules.
  It never replaces these values.
  Each row has a fix: turn the rule on, or add an extra rule for the key name.
  **Not a secret** hides a value until the list is turned off or CLIProxyAPI restarts.
  Each row of the list also shows the key name before the value.
  **Test a text** shows the watch values of a text.
- Click a trend chart to pin one minute, or drag across it to pin a range. The Rules table and the recent secrets show that time only, until you clear it or press Esc.
- Click a legend item to show only that item on its chart, or ⌘ or Ctrl and click to add or remove one. The scale fits the shown items.
- Pinch, or Ctrl or ⌘ and scroll, to zoom the charts. Swipe or Shift and scroll to move. Double-click or **Reset zoom** to show the whole range.
- 2 strips under the requests chart mark the minutes in which a request sent a secret unchanged in a signed field, and the minutes with blocked requests. A darker mark means more requests.
  Blocked requests are no longer dots on the chart, where they hid at the bottom.
- The trends and the rule counts per time range go on across restarts. Each run saves them in `<plugins.dir>/data/secretguard/runs/` once a minute and when it stops, and the next run goes on from them.
  The status has `history.stopped`, the minutes in which no run of the plugin ran.
- Both charts mark each stop of the plugin with a line: solid for a shutdown, dashed for an end without one. The time without a run is shaded, and the lines break there. Point at a line to see the requests that the stop cut.
- The memory chart splits the memory of the plugin by what it is for: plugin data, the scan cache, the work on requests, free heap, and the Go runtime.
  The Scan cache card shows the memory of the cache.

### Changed

- **Breaking:** the rules move under one `rules` key, with 3 sections: `replace`, `allow`, and `watch`.
  Each section has `rulesets`, gitleaks configurations in TOML with their own list of rules to turn off, and `extra` rules.
  The plugin comes with 3 rulesets: `gitleaks`, `secretguard` for its own rules, and `secretguard-watch`.
  You can use an edited copy of each, or add your own configurations, such as the one of your company.
- Rule IDs on the status page have the name of their ruleset, such as `gitleaks/github-pat`.
- An allow rule finds values in the text, as other rules do, and allows a value when its match covers the whole value. Before, an `allow` pattern had to match the whole value.
  Allowed values are not in the list of recent secrets.
- The Settings tab has a **General** card with the limits and the switch for the recent secrets, and one card for each section of the rules.
  A ruleset that comes with the plugin has **Edit a copy**, and a TOML can come from a file.
  - Each ruleset and extra rule is a row that opens to its editor.
    A ruleset lists its rules with a switch each and a filter, in place of a list of rule IDs to type.
  - **Add ruleset** offers the bundled rulesets that are not in use.
  - **Test a text** sits beside the form on a wide screen, runs as you type, and marks each value in the text. A click on a rule shows it in the form.
  - The plugin checks the form while you edit it. Errors show at their field when you leave it, and each card shows **Changed** and its number of errors.
  - The bar at the bottom lists the changes that are not saved, moves to the next error, and saves with ⌘S or Ctrl+S.
  - The warnings about the key file and the recent secrets show when you change that setting.
  - **Turn off rule** and **Turn on rule** in the recent secrets show the switch of that rule.
- The private key detector is a rule of the `secretguard` ruleset. A private key keeps no characters in the recent secrets, whatever rule finds it.
- **Sent unchanged** on the status page counts requests, not signed values. One request with a secret in 3 thinking blocks counts once.
- The Requests, Memory, and Plugin cards are now one compact Details card below the Rules table, so the recent secrets come right after the requests chart. The memory chart is in the Details card, with the parts of the memory. The version and the start time are in the page header only.
- The memory chart scales to the memory of the plugin, not to the memory limit. The limit line shows, with its value, when the memory comes near it.
  A few peaks far above the rest are cut at the top and marked with ▲ and their total.
- Plugin stops are at the bottom of the Overview tab.

### Fixed

- Secrets that went to the model API unchanged in real sessions are now replaced:
  - Each rule also scans text without its escapes and percent-encoding. A secret in a JSON file that a tool call writes, before a shell line continuation `\`, after a `\u0026` code, or in a percent-encoded URL is found.
  - `secretguard/google-oauth-client-secret` finds Google OAuth client secrets (`GOCSPX-`) without a key name.
  - `secretguard/secret-hex64` finds 64 hex digits after a name with `secret` in it, such as Cloudflare R2 secret keys in `ATT_RO_SECRET=` or in a table.
  - `secretguard/password-assignment` finds passwords with a digit or a symbol after a password key name. Before, most passwords were only listed as **Not replaced**.
  - `secretguard/generic-assignment` finds generated values after a key name that the gitleaks `generic-api-key` rule drops: values that hold one of its about 1,400 stopwords, such as `own-` or `use-`, and query parameters that end with `&`.

## [0.5.0] - 2026-12-16

### Added

- Each release has a plugin store zip for Linux, macOS, and Windows, each on amd64 and arm64, and `checksums.txt` covers all 6.
  Each zip holds only `secretguard.so`, `secretguard.dylib`, or `secretguard.dll`.
  The end-to-end test runs on each platform, in the CLIProxyAPI release for that platform.

### Changed

- The Linux build needs glibc 2.17 or later, as the CLIProxyAPI Linux release does. Before, it was built on Debian bookworm, and older systems could not load it.
- The macOS build needs macOS 13 or later.
  On macOS amd64 (Intel), CLIProxyAPI can load the plugin. The details are in CONTRIBUTING.md.

## [0.4.0] - 2026-12-16

### Added

- A status page in the CLIProxyAPI management center, at `/v0/resource/plugins/secretguard/dashboard`.
  It needs the management key of CLIProxyAPI.
  - It shows the scanned, replaced, blocked, and restored counts since the plugin started, and secrets in signed fields that went to the model API unchanged.
  - It shows requests per minute and the plugin's memory for the last 24 hours.
  - It shows the secrets that each rule replaced, with a switch to turn a rule off.
  - It shows each stop of the plugin with the open requests that it cut, also after a kill of CLIProxyAPI.
  - It edits the settings, checks them before it saves, and confirms when the plugin uses them.
  - It tests a text against the settings in the form.
- Management API routes for the page: `GET /v0/management/secretguard/status`, `POST /v0/management/secretguard/validate`, and `POST /v0/management/secretguard/test`.
- The plugin keeps its stop history in `<plugins.dir>/data/secretguard/runs/`.

### Changed

- The plugin settings no longer show in the generic plugin form of the management center. Edit them on the status page, or in `config.yaml`.
- An extra rule now needs an `entropy` from 0 to 8.

### Fixed

- `disabled_rules` can turn off the built-in rules `sk-prefixed-key`, `jwt-any-boundary`, and `url-credentials`. Before, these IDs made the configuration fail, and the plugin blocked every request.
- `disabled_rules: [private-key]` now also turns off the detector for cut private keys.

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

[1.1.1]: https://github.com/OnCloud125252/cpa-secretguard/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/OnCloud125252/cpa-secretguard/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/OnCloud125252/cpa-secretguard/compare/v0.5.0...v1.0.0
[0.5.0]: https://github.com/OnCloud125252/cpa-secretguard/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/OnCloud125252/cpa-secretguard/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/OnCloud125252/cpa-secretguard/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/OnCloud125252/cpa-secretguard/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/OnCloud125252/cpa-secretguard/releases/tag/v0.1.0
