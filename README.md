<div align="center">

# SecretGuard

**English** · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md)

CLIProxyAPI plugin that replaces secrets in model API requests with stable placeholders and restores them in responses.

Available in the [official CLIProxyAPI Plugin Store](https://github.com/router-for-me/CLIProxyAPI-Plugins-Store).

<img src="docs/images/dashboard.webp" width="720" alt="SecretGuard dashboard with sample request counts, a traffic chart, and a warning about secrets sent unchanged">

[Installation](#installation) · [Usage](#usage) · [Why SecretGuard?](#why-secretguard) · [Prompt caching](#prompt-caching)

</div>

## Highlights

- **Replace and restore.** Replace detected API keys, tokens, private keys, and passwords in JSON requests.
  [Restore them in replies and tool calls](#request-and-response), even when a placeholder spans multiple stream events.
- **Request-local restoration.** Restore from the [current request's map](#request-and-response), not from a history of original values.
- **Stable across turns.** Reuse placeholders for the same caller and value while the key stays the same.
  [Keep repeated history eligible for prompt caching](#prompt-caching).
- **Three rule modes.** Use Gitleaks and bundled rules, or add your own rules to [replace, allow, or watch](#rules) a value.
- **Block on errors.** When the plugin is loaded, it [blocks requests on invalid settings or scan errors](#limitations) instead of sending those requests unchecked.
- **Dashboard and alerts.** See rule hits, blocked requests, and traffic trends.
  [Send alerts](#monitoring) to Discord, Slack, or a JSON webhook.
- **Compare options.** See [Why SecretGuard?](#why-secretguard) for the trade-offs between CLIProxyAPI plugins.

## Installation

Use [CLIProxyAPI v8.1.27 or later](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.27).
Enable the Management API and set `plugins.enabled: true` in [the CLIProxyAPI configuration](https://github.com/router-for-me/CLIProxyAPI/blob/v8.1.27/config.example.yaml#L1508).
Releases support Linux, macOS, and Windows on amd64 and arm64.
The macOS builds require macOS 13 or later.
The Linux builds require glibc 2.17 or later.

### Install from the official Plugin Store

You do not need to add a store source or download a ZIP.

**Install enables the plugin.** Invalid settings can block traffic.
Back up your CLIProxyAPI configuration and install on a test instance first.
To undo a new install, uninstall SecretGuard in the management center.
Uninstalling removes the plugin's settings and stops protection for new requests.
It cannot undo requests already sent.

1. Open **Plugin Store** in the CLIProxyAPI management center.
2. Find SecretGuard and select **Install**.
   The store uses the plugin ID `secretguard`.
3. Open [the dashboard](http://127.0.0.1:8317/v0/resource/plugins/secretguard/dashboard) and enter your management key.
4. Check that the dashboard shows **Protecting**.

No placeholder key setup is required for a first install.
See [Placeholder key](#placeholder-key).

### Install from the command line

This command installs from the same store.
It uses the default local address and your CLIProxyAPI management key in `CPA_MANAGEMENT_KEY`.

```sh
curl --fail-with-body --silent --show-error --request POST \
  --header "Authorization: Bearer ${CPA_MANAGEMENT_KEY:?Set your CLIProxyAPI management key}" \
  http://127.0.0.1:8317/v8/management/plugins/store/secretguard/install
```

### Install manually

[Download the ZIP for your platform](https://github.com/OnCloud125252/cpa-secretguard/releases/latest).
Extract the library to `<plugins.dir>/<goos>/<goarch>/` and name it `secretguard-v<version>.<extension>`.
Set `plugins.configs.secretguard.enabled: true` and restart CLIProxyAPI.

After a command-line or manual install, open the dashboard and check for **Protecting**.

## Usage

| Mode | Use it to | Result |
| --- | --- | --- |
| Rule tester | Check a sample without calling a model. | A preview of what the rules match. |
| Model requests | Send JSON requests through CLIProxyAPI. | Placeholders upstream and restored values in replies. |

For a first check, open **Settings → Test a text** in the dashboard and paste this sample.
It uses a made-up password and a reserved example domain.

```text
postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
```

With the default rules, the tester shows **1 replaced** and lists `secretguard/url-credentials`.
The tester does not connect to the database or send the text to a model.

### Request and response

For a live request with that sample, the model gets the URL with `[[SECRET_<ID>]]` in place of the password.
If the model copies the placeholder into a reply or a tool argument, the client gets the original value from the current request's map.
The plugin drops that map when the request completes and does not write it to disk.
It cannot recover an original value from an old placeholder alone.

The [stream tests](redact/stream_test.go) cover Anthropic Messages, OpenAI Chat Completions, OpenAI Responses, and Gemini.

### Prompt caching

Providers such as [OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching) can reuse an unchanged prompt prefix.
Changing an early placeholder can make the provider process the rest of the history again.
SecretGuard reuses placeholder IDs for the same caller and value, and saves its key by default.
A new key, a rule change, or a value first detected in a later turn can still change the prefix.

The [local replay tool](CONTRIBUTING.md#replay-real-sessions) checks which parts of prior requests remain unchanged.
It measures bytes, not the model provider's cache hits, token counts, or cost.

#### Local replay results

We ran the [December 2026 prototype](https://github.com/OnCloud125252/cpa-secretguard/commit/52bab05) and SecretGuard v1.0.0 on the same reconstructed Pi session snapshot.
Both runs processed 172,337 requests, of which 169,938 had a reusable prefix before redaction.
A separate set of newer sessions checks v1.0.0 on different traffic.

| Version and sample | Comparable requests | Prefix breaks | Reusable bytes lost |
| --- | ---: | ---: | ---: |
| Prototype, historical snapshot | 169,938 | 70 | 0.011% |
| v1.0.0, same snapshot | 169,938 | 87 | 0.015% |
| v1.0.0, newer sessions | 15,428 | 8 | 0.001% |

On the same snapshot, v1.0.0 flagged 37,831 requests, up from 32,420.
It also broke 17 more prefixes.
The newer sample is separate and does not show a version-to-version gain.

In a separate December 11 replay, [`privacygateway` v0.1.8](https://github.com/modifiMou/cpa-privacygateway/releases/tag/v0.1.8) lost 98.6% of history bytes by that replay's estimate.
Its [per-request random placeholder prefix](https://github.com/modifiMou/cpa-privacygateway/blob/v0.1.8/redact/mapping.go#L50-L80) changes the masked text each time.
Its [default 1 MiB body limit](https://github.com/modifiMou/cpa-privacygateway/blob/v0.1.8/config.go#L61-L73) rejected 57,014 of 171,270 requests in that run.
That run used a different sample and method.
It was not a head-to-head benchmark.

### Placeholder key

The placeholder key makes placeholder IDs stable.
It is not your CLIProxyAPI management key or your model API key.

- **Default.** Leave `key_file` unset.
  The plugin creates and reuses `<plugins.dir>/data/secretguard/key`.
  If you run CLIProxyAPI in a container, keep the plugin data directory on a persistent volume.
- **Custom file.** Use `key_file` if you manage the key outside the plugin directory.
  Generate 32 random bytes and store them as 64 hex characters in a file that only authorized accounts can read.
  Keep the value out of `config.yaml` and source control.

**`key_file` changes the key source.** The plugin blocks model requests if it cannot read the file or the key format is invalid.
Back up the current key and test the new path on a test instance before you change production.
A different key changes placeholder IDs and can cause upstream prompt cache misses.
To undo the change, restore the previous key and setting.
This does not restore upstream cache entries that have expired.

In **Settings → General → Placeholder key file**, enter the file path.
Select **Save**.
Or add `key_file` to the existing `secretguard` settings in CLIProxyAPI:

```yaml
plugins:
  configs:
    secretguard:
      key_file: /run/secrets/secretguard-key
```

Use a path that the CLIProxyAPI process can read.
In a container, use the path inside the container.
After the change applies, check for **Protecting** on the dashboard.

### Rules

| Rule mode | Effect |
| --- | --- |
| `replace` | Sends a placeholder in place of the matching value. |
| `allow` | Keeps the original value when the rule covers the full match. |
| `watch` | Reports matches in **Recent secrets** when that list is on, without replacing them. |

For example, add a `watch` rule to measure how often a new credential format appears before you add a `replace` rule.
Use **Settings** to add a Gitleaks TOML ruleset, add a regular expression, or turn off specific rules.
Use the tester before you save.
See the [bundled rules](detect/rulesets) and the [rule settings](detect/ruleset.go).

### Monitoring

Use **Overview** to check rule hits, blocked requests, memory use, and the plugin's stop history.
Traffic trends persist across restarts.
**Recent secrets** is off by default.
If you enable it, the in-memory list shows masked values and why some went out unchanged.
If a secret found in scannable text also appears in a signed reasoning field, SecretGuard reports that field without changing it.

For example, subscribe a webhook to `protection_lost` and `protection_restored` to track configuration failures and recovery.
Use the webhook test button in **Settings** to check delivery.
Webhook events never contain a whole secret value.
To identify the values in `secrets_sent_unchanged` and `values_not_replaced`, turn on **Send masked values** for one webhook, or set `show_masked_values: true` on it.
That webhook then gets the first and last characters of each value, as **Recent secrets** shows them.

> [!WARNING]
> Turn on `show_masked_values` only for a channel that only you can read.
> The webhook service stores each message, and the ends of a value make the secret easier to guess.
> Each end shows at most 4 characters, and at most a quarter of the value.
> Turning the setting off stops new masked values, but it does not delete the messages that the service already stores.
See the [event types](notify/event.go).

### Dashboard language

The dashboard is available in English, 繁體中文 (Traditional Chinese), and 简体中文 (Simplified Chinese).
By default, it uses the language preference of your browser.
If the browser lists none of these languages, the dashboard shows English.
To change the language, select English, 繁體中文, or 简体中文 in the dashboard language chooser.
The dashboard remembers your choice in that browser.

## Why SecretGuard?

Choose SecretGuard if your coding agents need to pass credentials to tools without sending the original values to the model.

- **Keep tools working.** Restore known placeholders in replies and tool arguments, even when a placeholder spans multiple stream events.
  The plugin uses only the current request's map and does not write that map to disk.
- **Keep repeated history stable.** The plugin saves its key by default and reuses placeholder IDs for the same caller and value.
  See the [prompt-cache replay results](#local-replay-results).
- **Know when protection falls short.** The loaded plugin blocks requests on invalid settings or scan errors.
  It can report when a detected credential also appears in a signed reasoning field that it cannot change.

### Related plugins

| Plugin | When to choose it |
| --- | --- |
| [`privacyfilter`](https://github.com/rheodev/cpa-plugin-privacyfilter/tree/v0.3.0) or [`pii-filter`](https://github.com/helixnebulatech/cpa-plugin-pii-filter/tree/v0.4.0) | Mask contact details or other personal data on the request side without restoring it in replies. |
| [`cpa-reductant`](https://github.com/Moraxyc/cpa-reductant/tree/v0.1.12) or [`cpa-masking`](https://github.com/ygq-future/cpa-masking/tree/v0.1.2) | Use reversible masking with broader personal-data detection, such as names and addresses. |

`cpa-reductant` can preserve its key and prompt-cache state across restarts [when you set `key_path`](https://github.com/Moraxyc/cpa-reductant/blob/v0.1.12/docs/en/configuration.md#state-isolation--alerts).
`cpa-masking` can restore from a [stored history that includes original values](https://github.com/ygq-future/cpa-masking/blob/v0.1.2/internal/masking/history.go#L15-L25).
SecretGuard keeps no original-value history for restoration.

## Limitations

- **Rule coverage.** A value that no active replacement rule finds can reach the model.
  Keep credentials in a secret manager when the model does not need them.
- **Request scope.** The plugin checks JSON string values, not request headers or non-JSON uploads.
  It skips binary data and leaves signed or encrypted reasoning fields unchanged.
  Those fields can carry secrets from earlier requests.
- **Host dependency.** Blocking on configuration or scan errors works only while CLIProxyAPI has loaded the plugin.
  Verify **Protecting** after changes to the host or plugin.
- **Client-side handling.** Replies and tool calls can contain restored values.
  The plugin does not protect them from client logs or decide whether a tool should run.

## Contributing

Ask questions and report bugs in [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues).
Use sample values, not real credentials, in reports.
Pull requests are welcome.
See [Contributing](CONTRIBUTING.md) for build and test steps and [CHANGELOG.md](CHANGELOG.md) for release changes.

## License

[AGPL-3.0-only](LICENSE)
