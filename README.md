<div align="center">

# cpa-secretguard

CLIProxyAPI plugin that replaces secrets in model API requests with stable placeholders and restores them in responses

[Installation](#installation) · [Usage](#usage) · [Configuration](#configuration) · [Blocked requests](#blocked-requests) · [Limitations](#limitations)

</div>

Coding agents send files, shell output, and environment values to model APIs.
cpa-secretguard runs inside [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), finds secrets in each request, and sends placeholders such as `[[SECRET_V667VIXE]]` to the model API.
Your client gets the real values back in answers and tool calls, so the commands that the model writes still work.

## Highlights

- **Wide detection.** The plugin uses the 222 default [gitleaks](https://github.com/gitleaks/gitleaks) rules. It adds 3 rules for `sk-` keys, JWTs in URLs, and URL passwords, and a detector for PEM private keys that also finds cut keys. You can add your own rules in [Configuration](#configuration).
- **Stable placeholders.** A placeholder is an HMAC-SHA256 of the caller and the value. The same value from the same caller gets the same placeholder in every request and after a restart, so the prompt cache of the model API keeps working. Other callers get other placeholders, so they cannot learn which values you sent.
- **Restored answers.** The plugin puts the real values back in JSON responses and in streamed chunks, also when a placeholder is split across 2 chunks. Tool call arguments stay valid JSON.
- **Fail closed.** When the plugin cannot check a JSON request, it stops the request and does not send it. The client gets an error in its own API format. See [Blocked requests](#blocked-requests).
- **Short-lived secrets.** The plugin keeps the secrets of a request in memory only until that request completes. Its scan cache keeps offsets, not values.
- **End-to-end tested.** 22 checks run the plugin in CLIProxyAPI v8.1.27 with a mock model API. They cover OpenAI Chat Completions, the Responses API, and Claude Messages, with and without streaming.

## Installation

You need:

- CLIProxyAPI v8.1.27 or later in Docker. The plugin uses plugin schema 13 of the CLIProxyAPI v8.1.27 SDK. An older CLIProxyAPI rejects the plugin and sends requests without it.
- Docker on the machine that builds the plugin.

There are no prebuilt releases yet.
Run these steps in the directory that holds your CLIProxyAPI `docker-compose.yml`.

1. Build the plugin into the plugin directory of CLIProxyAPI.
   The build runs the unit tests first.

   ```sh
   git clone https://github.com/OnCloud125252/cpa-secretguard.git
   docker build --platform linux/amd64 --output plugins/linux/amd64 cpa-secretguard
   ```

   The build writes `plugins/linux/amd64/secretguard-v0.2.0.so` and a `SHA256SUMS` file.

2. Make the placeholder key: 32 random bytes as hex.
   Keep this key private.
   Do not change it later: a new key changes every placeholder, and the prompt cache of the model API misses once.

   ```sh
   mkdir -p secrets/secretguard
   openssl rand -hex 32 > secrets/secretguard/key
   chmod 600 secrets/secretguard/key
   ```

3. Add this line to the `volumes` list of the `cli-proxy-api` service in `docker-compose.yml`.
   The plugin reads the key from a file, because an environment variable shows in `/proc` and in child processes.

   ```yaml
   - ./secrets/secretguard:/run/secrets/secretguard:ro
   ```

4. Turn on the plugin in the CLIProxyAPI `config.yaml`.
   `enabled` and `priority` are CLIProxyAPI plugin settings.

   ```yaml
   plugins:
     enabled: true
     dir: "plugins"
     configs:
       secretguard:
         enabled: true
         priority: 100
         key_file: /run/secrets/secretguard/key
   ```

5. Start CLIProxyAPI again and check that the plugin is registered.

   ```sh
   docker compose up -d
   docker compose logs cli-proxy-api | grep -o "plugin registered plugin_id=secretguard.*version=[0-9.]*"
   ```

   The output must be this line:

   ```text
   plugin registered plugin_id=secretguard plugin_name=secretguard version=0.2.0
   ```

   If the line is not there, CLIProxyAPI sends requests without the plugin.
   See [Limitations](#limitations).

### Other platforms

The end-to-end test uses only linux/amd64.
These builds complete, but they are not tested in CLIProxyAPI.

For Linux arm64, change the platform and the output directory:

```sh
docker build --platform linux/arm64 --output plugins/linux/arm64 cpa-secretguard
```

For CLIProxyAPI on macOS without Docker, install Go 1.26.10 or later, then build the library with Go:

```sh
mkdir -p "plugins/darwin/$(go env GOARCH)"
cd cpa-secretguard
CGO_ENABLED=1 go build -trimpath -buildmode=c-shared \
  -o "../plugins/darwin/$(go env GOARCH)/secretguard-v0.2.0.dylib" ./cmd/secretguard
```

The file name must be `secretguard-v<version>` with the library extension of the platform.
CLIProxyAPI reads the plugin ID and the version from the file name.

## Usage

Your clients do not change.
They send requests to CLIProxyAPI as before.
In this example, `MODEL` is a model that your CLIProxyAPI serves, and `CLIPROXY_API_KEY` is a client key from `access.api-keys`.

```sh
curl -s http://127.0.0.1:8317/v1/chat/completions \
  -H "Authorization: Bearer $CLIPROXY_API_KEY" \
  -H "Content-Type: application/json" \
  --data @- <<EOF
{
  "model": "$MODEL",
  "messages": [{
    "role": "user",
    "content": "Why does postgres://app:Xk9vQ2mL7pR4tZ8w@db:5432/app time out?"
  }]
}
EOF
```

The model API gets the request with a placeholder in place of the password.
This is the `content` field that the model API got in the end-to-end test setup.
The placeholder ID comes from your key, so your ID is different.

```text
Why does postgres://app:[[SECRET_V667VIXE]]@db:5432/app time out?
```

When the model writes `[[SECRET_V667VIXE]]` in its answer or in a tool call, your client gets `Xk9vQ2mL7pR4tZ8w` in its place.
The model never sees the value.

A secret that the plugin finds in one field is replaced in every field of the request.
By default, values shorter than 8 characters are not replaced, because a short value also matches common words.

## Configuration

Put these keys under `plugins.configs.secretguard` in the CLIProxyAPI `config.yaml`.
Only `key_file` is required.

| Key | Default | Description |
|---|---|---|
| `key_file` | none | File with the placeholder key: 64 or more hex characters. |
| `max_body_bytes` | 1 GiB | Largest request body to scan, in bytes. The plugin blocks larger requests. |
| `min_length` | 8 | Shortest secret to replace, in characters. |
| `allow` | none | List of regular expressions. Values that fully match one are never replaced. |
| `disabled_rules` | none | List of gitleaks or built-in rule IDs to turn off. |
| `extra_rules` | none | List of your own rules, in gitleaks terms. See the example below. |
| `scan_cache_entries` | 200000 | Number of string values whose scan result is cached, so history that is sent again is not scanned again. |
| `memory_limit_mib` | 256 | Soft limit for the Go heap of the plugin. Above it, the plugin collects garbage more often. |
| `request_ttl_seconds` | 3600 | The plugin forgets a request with no completion after this idle time. |

The built-in rule IDs are `sk-prefixed-key`, `jwt-any-boundary`, `url-credentials`, and `private-key`.
For the gitleaks rule IDs, see the [gitleaks default config](https://github.com/gitleaks/gitleaks/blob/master/config/gitleaks.toml).

This example allows test keys, turns off one gitleaks rule, and adds a rule for an in-house token format:

```yaml
secretguard:
  enabled: true
  key_file: /run/secrets/secretguard.key
  allow:
    - "sk-test-[A-Za-z0-9]+"
  disabled_rules:
    - generic-api-key
  extra_rules:
    - id: internal-token
      regex: '\b(itk_[A-Za-z0-9]{32})\b'
      secret_group: 1
      keywords: [itk_]
      entropy: 3
```

An extra rule has these fields:

| Field | Description |
|---|---|
| `id` | Rule ID. It must not be the ID of an existing rule. |
| `regex` | Expression that matches the secret, or captures it in `secret_group`. |
| `secret_group` | Number of the capture group that holds the secret. 0 is the full match. |
| `keywords` | Words that must occur in the text before the expression runs. A rule without keywords runs on every string. |
| `entropy` | The rule drops values with a Shannon entropy at or below this value. |

A configuration error does not stop CLIProxyAPI.
The plugin blocks every request until you fix the error, and each error response says what is wrong.

## Blocked requests

When the plugin cannot check a JSON request, it does not send the request.
It stops the request with one of these errors:

| Code | Status | Cause |
|---|---|---|
| `secretguard_malformed_json` | 400 | The request body is not valid JSON. |
| `secretguard_body_too_large` | 413 | The request body is larger than `max_body_bytes`. |
| `secretguard_internal` | 500 | The configuration is broken, for example the key file is missing, or the plugin had an internal error. |

The error body uses the API format of the client: OpenAI, Claude, or Gemini.
In the OpenAI format, `error.code` holds the code.
In every format, the message says why the plugin blocked the request.
This is the message when the key file is missing:

> secretguard blocked this request: internal error: secretguard is not configured: cannot read key_file /run/secrets/secretguard/key: no such file or directory

## Limitations

- **No protection when the plugin is not loaded.** If `plugins.enabled` is false, or the file is in the wrong directory, CLIProxyAPI sends requests without the plugin. Check the `plugin registered` log line after each change.
- **Pattern-based detection.** A secret that no rule matches goes to the model API unchanged. Add `extra_rules` for your own formats.
- **Signed fields stay unchanged.** Thinking text, signatures, and encrypted reasoning go to the model API as they are, because the provider checks their signatures. A secret in these fields usually comes from history that was sent before you installed the plugin. Start a new session to remove it.
- **Base64 data is not scanned.** Images and other base64 data go to the model API as they are.
- **Reasoning text keeps placeholders.** The plugin does not restore reasoning text in answers. Your client sees placeholders there, and the real values never go back into signed fields.
- **The model cannot use the value.** The model sees only the placeholder. For example, it cannot decode a JWT or check the strength of a password.
- **JSON bodies only.** Other bodies, such as multipart audio uploads for transcription, pass unchanged.
- **Other request plugins.** The plugin scans the request body before credential selection only. In CLIProxyAPI v8.1.18 to v8.1.27, the body after credential selection is the same body. This is safe only if no other plugin changes the request body after credential selection.
- **Memory use.** A scan holds about 3 copies of the request body. Set `max_body_bytes` below one third of the memory that is free for CLIProxyAPI.

## Contributing

Report bugs and ask questions in [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues).
Do not put real secrets in an issue.
For the build, test, and project layout, read [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[AGPL-3.0-only](LICENSE)

If you change the plugin and run it in a CLIProxyAPI that other people use over a network, you must offer them the source code of your changed version.
