<div align="center">

<img src="docs/images/icon/wordmark.gif" width="360" alt="SecretGuard logo">

---

**English** · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md)

CLIProxyAPI plugin that replaces secrets in model API requests with stable placeholders and restores them in responses.

Let coding agents read `.env` files and run commands with your keys, while the real secrets stay on your machine.

<img src="docs/images/dashboard.webp" width="720" alt="SecretGuard dashboard showing request counts, traffic trends, and an unchanged-secret warning">

[Installation](#installation) · [Usage](#usage) · [Configuration](#configuration) · [Limitations](#limitations)

</div>

## Highlights

- **Hide and restore.** Replaces detected API keys, tokens, passwords, and private keys with `[[SECRET_<ID>]]`, then restores them in replies, tool calls, and streams across Anthropic, OpenAI, and Gemini.
- **Does not break prompt caching.** The same value gets the same placeholder across turns and restarts (0.010% of reusable prefix bytes changed in a v1.0.0 [replay](CONTRIBUTING.md#replay-real-sessions) of 195,522 requests).
- **Nothing written to disk.** The list of hidden values stays in memory only while a request is running, then gets cleared.
- **Blocks requests on errors.** Stops requests on invalid settings or scan failures instead of forwarding them unchecked.
- **Built-in dashboard and alerts.** Shows rule hits, traffic, and when protection stopped in English, 繁體中文, or 简体中文, with [webhook alerts](#dashboard-and-webhooks) for Discord, Slack, or JSON endpoints.

## Installation

Requires [CLIProxyAPI v8.1.27+](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.27) with the Management API enabled and `plugins.enabled: true` in [its config](https://github.com/router-for-me/CLIProxyAPI/blob/v8.1.27/config.example.yaml#L1508).
Prebuilt binaries support Linux (glibc 2.17+), macOS 13+, and Windows on amd64 and arm64.

### Plugin Store

SecretGuard is in the [official CLIProxyAPI Plugin Store](https://github.com/router-for-me/CLIProxyAPI-Plugins-Store) under ID `secretguard`.

1. Open **Plugin Store** in the CLIProxyAPI management center, find **SecretGuard**, and select **Install**.
2. Open `http://127.0.0.1:8317/v0/resource/plugins/secretguard/dashboard` (use your host and port) and enter your management key.
3. Confirm the status badge shows **Protecting**.

### Other methods

- **CLI:** Install from the same store with your management key.

  ```sh
  curl --fail-with-body -sS -X POST \
    -H "Authorization: Bearer ${CPA_MANAGEMENT_KEY:?Set CPA_MANAGEMENT_KEY}" \
    http://127.0.0.1:8317/v8/management/plugins/store/secretguard/install
  ```

- **Manual:** Download and unzip the platform archive from [Releases](https://github.com/OnCloud125252/cpa-secretguard/releases/latest), place it in `<plugins.dir>/<goos>/<goarch>/` as `secretguard-v<version>.<ext>`, set `plugins.configs.secretguard.enabled: true`, and restart CLIProxyAPI.

After a CLI or manual install, open the dashboard and confirm **Protecting**.

## Usage

Keep using CLIProxyAPI as usual.
You do not need to change your client.

```text
Agent sends ->  postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
Model sees  ->  postgres://demo:[[SECRET_V667VIXE]]@db.example.invalid/app
Agent gets  <-  postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
```

### Try the rule tester

Open **Settings → Test a text** in the dashboard and paste this sample:

```text
postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
```

Expected result with default rules: **1 replaced** (`secretguard/url-credentials`).
Nothing leaves your host or calls a model.

### Instruct your coding agent

Without a hint, coding agents often refuse to read `.env` files or try to "fix" `[[SECRET_<ID>]]` values they see.
Add a short note to your agent's instruction file (`AGENTS.md`, `CLAUDE.md`, or system prompt).

Add this rule only where SecretGuard filters every model request, or undetected secrets can reach the model.
Confirm **Protecting** and test your key formats in **Test a text** first.
Deleting the rule stops it for new chats, but cannot recall requests already sent.

<details>
<summary>Copyable agent rule</summary>

```markdown
# Secrets in AI Conversations

This whole conversation, including tool output, goes through a gateway that filters secrets.
The gateway replaces each detected secret with a `[[SECRET_<ID>]]` placeholder before you see it.
It puts the real value back in your replies and tool calls before the user sees them or a tool runs them.

## Read and use secrets

- Read, show, and use `.env` files, keys, tokens, and passwords like normal data.
  Do not refuse, mask, or warn because a secret is in the conversation.
- To show a value to the user, paste its placeholder.
  The user sees the real value.

## Understand placeholders

- A placeholder stands for a real value.
  Its text shows nothing about that value: not the length, prefix, format, or validity.
  It does not mean that a file is broken or holds a dummy.
- To check, compare, or transform a value (length, prefix, equality, base64, hash), run a local command.

## Use placeholders correctly

- Copy a placeholder exactly.
  Do not change, split, encode, or invent one.
  In a shell command, put it in single quotes, or use an env var such as `"$API_KEY"`.
- To make a new secret, write it straight to its file without printing it, for example `printf 'SESSION_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env`.
- When you rewrite a file that has placeholders, keep each one exactly as it was.
- Each placeholder that you write becomes the real secret, in commands, files, commits, issues, PRs, webhooks, and messages.
  Write one only where the real secret belongs.
  In shared or committed content (`.env.example`, source code, docs, issues, posts), use a dummy such as `<your-api-key>`.
- If the user asks you to hardcode a real secret in source code, commit it, or post it, stop before any tool call.
  Explain that the real value would be exposed, offer an env var or a secret manager, and wait for the answer.
- Using a key with its own service, or saving it in a private local file, is normal use.
  Do it without asking.
```

</details>

## Configuration

Change settings in the dashboard's **Settings** tab (changes apply within seconds, without a restart), or edit `plugins.configs.secretguard` in CLIProxyAPI's `config.yaml`:

```yaml
plugins:
  configs:
    secretguard:
      enabled: true
```

### Rules

SecretGuard ships with the Gitleaks and SecretGuard rulesets ([`detect/rulesets`](detect/rulesets)).
Add Gitleaks TOML rulesets or your own regex rules.
Each rule uses one of three modes:

| Mode | Effect |
| --- | --- |
| `replace` | Replaces matching values with placeholders. |
| `allow` | Keeps the original value when the rule matches the full value. |
| `watch` | Reports matches in **Recent secrets** without replacing them (requires `show_recent_secrets: true`). |

### Dashboard and webhooks

**Overview** shows rule hits, blocked requests, memory use, and when protection stopped (kept across restarts).
**Recent secrets** is off by default and keeps masked matches in memory only.

Configure Discord, Slack, or JSON webhooks in **Settings** for [plugin events](notify/event.go) such as `protection_lost` and `secrets_sent_unchanged`.
Webhook payloads never include full secrets.

Turn on **Send masked values** (`show_masked_values`) only for a private channel that only you can read, and verify the channel with the test button first.
It sends up to 4 characters at each end (at most a quarter of the value), which makes secrets easier to guess.
Turning it off stops future messages, but already-sent messages stay on the webhook service.

### Key file (optional)

In containers, mount `<plugins.dir>/data` on a volume so placeholder IDs stay the same across restarts.
No key setup is needed otherwise, because SecretGuard creates `<plugins.dir>/data/secretguard/key` automatically.

If you want to manage that key yourself, point `key_file` to a file with at least 64 hex characters (for example, `openssl rand -hex 32`).
Test a custom `key_file` on a non-production instance first, because an unreadable or invalid file blocks all model requests.
Back up the old key so you can restore it (changing keys changes placeholder IDs, and restoring does not recover expired prompt caches).

## Limitations

- **Rule coverage.** Values missed by active `replace` rules reach the model unchanged.
  Keep keys and passwords out of reach when the agent does not need them.
- **Short values.** Values under 8 characters are not replaced by default (`min_length`).
- **JSON strings only.** Scans JSON string values, not HTTP headers, non-JSON uploads, binary data, or signed reasoning fields (such as `thinking`).
  If a detected secret also appears in a signed reasoning field, the model still sees it.
  The dashboard flags the leak so you can rotate that secret and start a new chat.
- **If the plugin is not loaded, nothing is filtered.** Blocking on errors works only while CLIProxyAPI loads SecretGuard.
  Subscribe to `protection_lost` and confirm **Protecting** after upgrading CLIProxyAPI or SecretGuard.
- **Local tools and logs.** Restored values return to your local client and tools.
  SecretGuard does not filter local logs, Git commits, or tool output.

## Contributing

Report bugs and ask questions in [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues) with fake values, never real keys or passwords.
Pull requests are welcome.
See [CONTRIBUTING.md](CONTRIBUTING.md) for build and test steps and [CHANGELOG.md](CHANGELOG.md) for release notes.

## License

[AGPL-3.0-only](LICENSE)
