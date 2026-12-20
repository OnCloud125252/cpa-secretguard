<div align="center">

# cpa-secretguard

CLIProxyAPI plugin that replaces secrets in model API requests with stable placeholders and restores them in responses

[Installation](#installation) · [Usage](#usage) · [Status page](#status-page) · [Recent secrets](#recent-secrets) · [Webhooks](#webhooks) · [Configuration](#configuration) · [Blocked requests](#blocked-requests) · [Limitations](#limitations)

</div>

Coding agents send files, shell output, and environment values to model APIs.
cpa-secretguard runs inside [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), finds secrets in each request, and sends placeholders such as `[[SECRET_V667VIXE]]` to the model API.
Your client gets the real values back in answers and tool calls, so the commands that the model writes still work.

## Highlights

- **Wide detection.** The plugin uses the 222 default [gitleaks](https://github.com/gitleaks/gitleaks) rules. It adds 8 rules for `sk-` keys, JWTs in URLs, URL passwords, PEM private keys (also cut ones), Google OAuth client secrets, hex secret keys, passwords, and generated values that the gitleaks rules drop. Each rule also scans text without its escapes, so a secret in escaped JSON or after a shell line continuation is found. You can add your own gitleaks configurations and rules, and rules for values to allow or only watch. See [Rules](#rules).
- **Stable placeholders.** A placeholder is an HMAC-SHA256 of the caller and the value. The same value from the same caller gets the same placeholder in every request and after a restart, so the prompt cache of the model API keeps working. Other callers get other placeholders, so they cannot learn which values you sent.
- **Restored answers.** The plugin puts the real values back in JSON responses and in streamed chunks, also when a placeholder is split across 2 chunks. Tool call arguments stay valid JSON.
- **Fail closed.** When the plugin cannot check a JSON request, it stops the request and does not send it. The client gets an error in its own API format. See [Blocked requests](#blocked-requests).
- **Short-lived secrets.** The plugin keeps the secrets of a request in memory only until that request completes. Its scan cache keeps offsets, not values. The optional list of [recent secrets](#recent-secrets) keeps only the first and last characters of each value.
- **Status page.** A page in the CLIProxyAPI management center shows what the plugin replaced, blocked, and restored, with trends for the last 30 days. It also shows what happened to open requests when CLIProxyAPI stopped, and it edits and tests the settings. See [Status page](#status-page).
- **Recent secrets.** When you turn it on, the status page lists the secrets of the run with their first and last characters, so you can check a detection, find the value behind a placeholder, and see which secrets went to the model API unchanged. See [Recent secrets](#recent-secrets).
- **Webhooks.** The plugin sends a message to Discord, Slack, or your own endpoint when it starts to block every request, when a secret goes to the model API unchanged, when it stops, and at other changes of state. Events that come in numbers go out once a minute in one message. See [Webhooks](#webhooks).
- **End-to-end tested on 6 platforms.** On Linux, macOS, and Windows, each on amd64 and arm64, 112 checks run the release build of the plugin in the CLIProxyAPI v8.1.27 release with a mock model API. They cover OpenAI Chat Completions, the Responses API, and Claude Messages, with and without streaming, 256 requests at once, a missing key file, the key that the plugin makes itself, the status page, the list of recent secrets and its watch rules, an own ruleset saved through the Management API, a settings change, the webhook events, a kill of CLIProxyAPI, and the trends that go on across restarts.
- **Ready for the plugin store.** Each release has the zip files and checksums that the CLIProxyAPI plugin store installs, for all 6 platforms, with build provenance.

## Installation

You need CLIProxyAPI v8.1.27 or later, with plugin support.
The plugin uses plugin schema 13, and an older CLIProxyAPI rejects it and sends requests without it.
Each release has a build for these platforms:

| Platform | Release file | Install as |
|---|---|---|
| Linux, amd64 or arm64 | `secretguard_<version>_linux_<arch>.zip` | `plugins/linux/<arch>/secretguard-v<version>.so` |
| macOS, amd64 or arm64 | `secretguard_<version>_darwin_<arch>.zip` | `plugins/darwin/<arch>/secretguard-v<version>.dylib` |
| Windows, amd64 or arm64 | `secretguard_<version>_windows_<arch>.zip` | `plugins\windows\<arch>\secretguard-v<version>.dll` |

The Linux build needs glibc 2.17 or later, as the CLIProxyAPI Linux release does.
It also loads in the CLIProxyAPI Docker image.
The `_no-plugin` builds of CLIProxyAPI cannot load plugins.
The macOS build needs macOS 13 or later.

The plugin directory of CLIProxyAPI must be on storage that persists, for example a Docker volume.
The plugin keeps its placeholder key, its stop history, and its trends there.
See [The placeholder key](#the-placeholder-key).

### From the plugin store

The plugin is not in the CLIProxyAPI plugin store yet.
The release files have the format of the store, so the store can install the latest release when the plugin is listed.
The store picks the file for your platform, turns on the plugin, and the plugin makes its own key, so no more setup is necessary.
After a store install, do step 4 of [From a release](#from-a-release) to check that the plugin is registered.

### From a release

These steps are for the CLIProxyAPI Docker image on Linux amd64.
Run them in the directory that holds your CLIProxyAPI `docker-compose.yml`.
The `plugins` directory there is the plugin directory of CLIProxyAPI.
For another platform, replace `linux_amd64` and `plugins/linux/amd64` with the release file and the path from the table above.

1. Download the plugin and check its checksum.

   ```sh
   latest=$(curl -fsSL -o /dev/null -w '%{url_effective}' https://github.com/OnCloud125252/cpa-secretguard/releases/latest)
   version=${latest##*/v}
   base=https://github.com/OnCloud125252/cpa-secretguard/releases/download/v$version
   curl -fsSLO "$base/secretguard_${version}_linux_amd64.zip"
   curl -fsSLO "$base/checksums.txt"
   sha256sum -c --ignore-missing checksums.txt
   ```

   The last command must print `secretguard_<version>_linux_amd64.zip: OK`.
   On macOS, use `shasum -a 256 -c --ignore-missing checksums.txt`.
   On Windows, run `(Get-FileHash <zip>).Hash.ToLower()` in PowerShell, and compare the output with the line in `checksums.txt`.

2. Put the plugin in the plugin directory.
   The file name must be `secretguard-v<version>` with the extension of the platform, because CLIProxyAPI reads the plugin version from the file name.

   ```sh
   mkdir -p plugins/linux/amd64
   unzip -p "secretguard_${version}_linux_amd64.zip" secretguard.so > "plugins/linux/amd64/secretguard-v$version.so"
   ```

   Remove older `secretguard-v*` files from the directory.
   When there are several, CLIProxyAPI loads the highest version.

3. Turn on the plugin in the CLIProxyAPI `config.yaml`.
   `enabled` and `priority` are CLIProxyAPI plugin settings.

   ```yaml
   plugins:
     enabled: true
     dir: "plugins"
     configs:
       secretguard:
         enabled: true
         priority: 100
   ```

4. Start CLIProxyAPI again, and check that the plugin is registered.

   ```sh
   docker compose up -d
   docker compose logs cli-proxy-api | grep -o "plugin registered plugin_id=secretguard.*version=[0-9.]*"
   ```

   The output must be this line, with the version that you installed:

   ```text
   plugin registered plugin_id=secretguard plugin_name=secretguard version=<version>
   ```

   Without Docker, look for the same line in the output of CLIProxyAPI.
   If the line is not there, CLIProxyAPI sends requests without the plugin.
   See [Limitations](#limitations).

5. Send one request through CLIProxyAPI, as in [Usage](#usage).
   The plugin makes its key at the first start, at `plugins/data/secretguard/key`.

### From source

On Linux, the build needs Docker, and it builds on manylinux2014 for the glibc 2.17 baseline.
Use `linux/arm64` in both places for arm64.

```sh
git clone https://github.com/OnCloud125252/cpa-secretguard.git
docker build --platform linux/amd64 --target dist --output plugins/linux/amd64 cpa-secretguard
```

The build writes `plugins/linux/amd64/secretguard-v<version>.so` and a `SHA256SUMS` file.
Then do steps 3 to 5 of [From a release](#from-a-release).

On macOS and Windows, the build needs Go 1.26.10 or later and a C compiler, and it runs on the platform that it builds for.
This is the macOS build:

```sh
cd cpa-secretguard
version=$(sed -n 's/^const Version = "\(.*\)"$/\1/p' gateway/plugin.go)
mkdir -p "../plugins/darwin/$(go env GOARCH)"
CGO_ENABLED=1 MACOSX_DEPLOYMENT_TARGET=13.0 go build -trimpath -buildmode=c-shared -ldflags='-s -w' \
  -o "../plugins/darwin/$(go env GOARCH)/secretguard-v$version.dylib" ./cmd/secretguard
```

On Windows, run the same commands in Git Bash, without `MACOSX_DEPLOYMENT_TARGET`, with `windows` in place of `darwin` and the output `secretguard-v$version.dll`.
On Windows arm64, set `CC` to the full path of `bin/aarch64-w64-mingw32-clang.exe` in [llvm-mingw](https://github.com/mstorsjo/llvm-mingw), because a MinGW GCC makes x86-64 code only.
The build also writes a `.h` file next to the library, which CLIProxyAPI does not use.

### The placeholder key

The plugin makes each placeholder from a secret key, so that the model API cannot guess which value a placeholder stands for.
Keep the key private.
A person with the key can test a guessed value against a placeholder.

By default, the plugin makes its own key:

- At the first start, it writes 32 random bytes as hex to `<plugins.dir>/data/secretguard/key`, with mode 0600 in a directory with mode 0700. Windows has no file modes: there, the key file gets the access list of the plugin directory, so keep that directory private.
- `<plugins.dir>` is `plugins.dir` from the CLIProxyAPI `config.yaml`. A relative directory is relative to the working directory of CLIProxyAPI.
- At each later start, it reads the same file. It never replaces a file that is there.

If the key is lost, the plugin makes a new one.
No secret is exposed, but every placeholder changes, and the prompt cache of the model API misses once.

Use your own key file instead when one of these is true:

- You keep secrets in a secret store, such as Infisical, Vault, or Kubernetes secrets.
- Several CLIProxyAPI instances must make the same placeholders.
- The plugin directory is not on storage that persists.

To use your own key:

1. Make the key: 32 random bytes as hex.

   ```sh
   mkdir -p secrets/secretguard
   openssl rand -hex 32 > secrets/secretguard/key
   chmod 600 secrets/secretguard/key
   ```

2. Add this line to the `volumes` list of the `cli-proxy-api` service in `docker-compose.yml`.
   Use a file, not an environment variable: the plugin runs inside the CLIProxyAPI process, and an environment variable shows in `/proc` and in child processes.

   ```yaml
   - ./secrets/secretguard:/run/secrets/secretguard:ro
   ```

3. Set `key_file` under `plugins.configs.secretguard` in `config.yaml`, and start CLIProxyAPI again.

   ```yaml
   key_file: /run/secrets/secretguard/key
   ```

When the plugin cannot read its key, or cannot make one, it blocks every request.
See [Blocked requests](#blocked-requests).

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

## Status page

The plugin adds a **secretguard** entry to the menu of the CLIProxyAPI management center.
You can also open the page directly at `http://<host>:<port>/v0/resource/plugins/secretguard/dashboard`.

The page needs the management key of CLIProxyAPI, which is `management.secret-key` in `config.yaml`.
When the Management API is off, the page cannot load its data.
The page asks for the key once and keeps it in the browser tab until the tab closes.
It sends the key only to the CLIProxyAPI that serves the page.

The **Overview** tab shows:

- Whether the plugin protects requests now, or blocks every request because of a configuration error.
- Counts since the plugin started: scanned requests, requests with secrets, replaced secrets, blocked requests, and requests that sent a secret to the model API unchanged in a signed field.
- Requests for the last hour, 6 hours, 24 hours, 48 hours, 7 days, or 30 days: scanned and with secrets. Up to 48 hours, the chart has a point per minute, 5 minutes, or 10 minutes. The 7-day and 30-day ranges have a point per hour and per 3 hours. 2 strips under the chart mark the minutes in which a request sent a secret unchanged, and the minutes with blocked requests: the more requests, the darker the mark.
- In the Details card, the memory of the plugin for the same time, by what it is for: plugin data such as the compiled rules, the scan cache, the work on requests, free heap that the Go runtime keeps for the next requests, and the Go runtime. The scan cache is an estimate of about 176 bytes per entry. The plugin measures its own data when it applies its settings, with one garbage collection. The memory limit shows as a labeled line when the memory comes near it. When a few peaks are much higher than the rest, the chart cuts them at the top and marks each with ▲ and its total.
- On both charts, a line marks each stop of the plugin: a solid line for a shutdown, and a dashed line for an end without a shutdown, such as a kill. A dashed line shows the last checkpoint: the plugin stopped some seconds later. The time without a run is shaded, and the lines break there. Point at a line to see the stop and the requests that it cut.
- Click a chart to pin one minute, or drag across it to pin a range: the rules and the recent secrets then show that time only. Click the same point again, or the × on the time, to show all again.
- Pinch, or hold Ctrl or ⌘ and scroll, to zoom a chart around the pointer. A zoom of 6 hours or less shows one point per minute, also in the 24-hour and 48-hour ranges. In the 7-day and 30-day ranges, a zoom of 15 days or less shows one point per hour. Swipe sideways, or hold Shift and scroll, to move along the time. Double-click a chart or click **Reset zoom** to show the whole range. A plain scroll still scrolls the page.
- Click an item of a chart legend to show only that item, and click it again to show all. Hold ⌘ or Ctrl and click to add or remove one item. The scale fits the items that the chart shows. On the memory chart, the shown parts stack from 0.
- The [recent secrets](#recent-secrets), when you turn them on.
- Each replace rule with its ruleset and the secrets that it replaced, with a switch to turn the rule off.
- Details: the memory chart, open requests, restored placeholders, blocked requests by cause, the scan cache, and the placeholder key.
- Each stop of the plugin, from a restart of CLIProxyAPI or a plugin update, with the number of open requests that it cut.

A cut request ends with an error for the client, and the client can send it again.
No secret leaks: the plugin keeps the secrets of a request in memory only, and the new request gets the same placeholders.
CLIProxyAPI closes open requests at once when it stops, unless `server.shutdown-timeout` in `config.yaml` is above 0.

The **Settings** tab edits the keys of [Configuration](#configuration).
Before it saves, the plugin checks the new settings, so that a mistake does not make it block every request.
The page saves to `config.yaml` through the Management API, and the plugin uses the new settings within seconds, without a restart.
If someone else changed `config.yaml` after the page read it, the page does not save, and it names the changed keys.
**Test a text** sits beside the form on a wide screen.
It shows which rules find a secret in a text, and whether the plugin would replace it, with the settings in the form.
It runs again after each change of the text or of the form, and marks each value in the text.
A click on the rule of a value shows that rule in the form.

The plugin checks the form while you edit it, and an error shows at its field when you leave the field.
Each card shows **Changed** and the number of its errors.
The bar at the bottom lists the changes that are not saved, and a click on one moves to its field.
⌘S or Ctrl+S saves.
Each ruleset lists its rules with a switch each, and a filter, so you turn a rule off without typing its ID.

The counts start again at each start of the plugin.
The trends and the rule counts per time range go on across restarts. They keep one point per minute for the last 48 hours, and one point per hour for the last 30 days.
The page asks only for the history of the time ranges that it shows, so a refresh every 5 seconds stays small.
The stop history keeps the last 20 stops, in `<plugins.dir>/data/secretguard/runs/`.
The trends are there too: each run saves its own once a minute and when it stops, and the next run goes on from the run that ended last.
After a kill, the trends lose the minute of the kill.
The trends hold counts and rule IDs only, never a secret.
When CLIProxyAPI ends without a shutdown, for example after a kill, the next start records the stop.
Its counts come from the last checkpoint, which the plugin writes every 10 seconds while the number of open requests changes.

## Recent secrets

The counts on the status page do not tell which value a rule found.
When you set `show_recent_secrets: true`, the plugin keeps a list of the secrets that it replaced, and the **Overview** tab shows it.
Use the list to:

- Check that the plugin replaced a secret that you sent: you can see its first and last characters.
- Find the value behind a placeholder: paste `[[SECRET_<ID>]]` from an answer or from reasoning text in the search box.
- Find a false detection, such as a commit hash that a rule took for a key: **Turn off rule** opens the Settings tab with that rule turned off, and you save the change there.
- Find the secrets that went to the model API unchanged in a signed field, such as thinking text: the page marks them **Sent unchanged** and tells you to rotate them. Point at the mark, or move the keyboard focus to it, to see which fields held the secret, why the plugin cannot change those fields, and how the secret got there.

Each row holds the rule, the placeholder, the first and last characters, the length, the number of requests that held the value, and when the plugin saw it first and last.
The plugin also marks the times in which a request held the value, so a time that you pin on a chart shows only the secrets of that time.
It marks them as the charts do: minutes for the last 48 hours, whole hours up to 30 days, and nothing older. The marks take a fixed 456 bytes per row, whatever the traffic.
The page asks for the list with the pinned time, as `?from=<seconds>&to=<seconds>`, and the plugin tells in `in_window` which rows a request held then.
For a time before the list started, only the Rules table has data.
The plugin keeps one row per value and client key: each client key gets its own placeholders.

The plugin limits what the list keeps:

- It keeps at most 4 characters at each end, and at most an eighth of the value at each end. A value of 8 characters shows 1 character at each end, and a shorter value shows none. A private key shows none, because its ends are the fixed PEM lines.
- It never keeps the whole value. It makes the characters to show when it adds a row.
- It keeps the list in its memory only, and never writes it to disk. The request log of CLIProxyAPI skips the Management API, so the log does not record the list either.
- A row stays until you forget it, or until the list is cleared. It does not expire.
- It keeps at most 100 rows marked **Sent unchanged**, 300 replaced secrets, and 100 rows marked **Not replaced**. When a kind is full, it drops the row of that kind seen least recently. A kind never drops the rows of another kind, so values that are often not secret never push out a secret. The card tells how many rows of each kind it dropped since the list started.
- It clears the list when you turn the setting off, when the settings have an error, and when CLIProxyAPI stops or restarts.

The page shows the list only after you click **Show the list**, and **Hide** removes it from the page again.
**Forget** removes one row, and **Forget all** removes every row.

### Find what the rules miss

A secret that no rule replaces goes to the model API unchanged.
While the list is on, the plugin also looks for these values, and lists them as **Not replaced**.
It never replaces them, so a wrong match does not change the prompt.
A value is listed when one of these finds it:

| Reason | What found it | What to do if it is a secret |
|---|---|---|
| Rule off | A replace rule that the `disabled` list of its ruleset turns off. | **Turn on rule** opens the Settings tab with the rule turned on. |
| Too short | A replace rule found it, but it is shorter than `min_length`. | Lower `min_length`. A low value also replaces short words. |
| Watch | `secretguard-watch/assignment`: a value after a key name that sounds like a secret, such as `DB_PASSWORD=` or `"api_key":`. | **Add a rule** opens the Settings tab with an extra replace rule for the values after that key name. |
| Watch | `secretguard-watch/high-entropy`: a random string of 24 or more characters with small and capital letters and digits. UUIDs, hex hashes, and paths are left out. | Add a replace rule for its format. |
| Watch | A watch rule of your own. | Add a replace rule with the same pattern. |

A value that an allow rule covers is not in the list.

Each row also shows the key name before the value, when there is one, such as `DB_PASSWORD`.
The key name helps you tell a secret from a code name.
The plugin keeps at most 32 characters of it, and leaves out the user name of a URL.

Rotate a value that is a secret: it already went to the model API.
For a value that is not a secret, click **Not a secret**.
The plugin then skips that value until the list is turned off or CLIProxyAPI restarts.
It keeps only the ID of the value, which is a keyed hash, as a placeholder is.

The watch costs time: while the list is on, a scan of a new text takes longer, about 1.6 times as long in a test with 40 KB of code.
History that the client sends again comes from the scan cache, so it is not scanned again.
**Test a text** on the Settings tab also shows the watch values of a text.
The watch finds only what its patterns describe, so some secrets still go through unnoticed.

Before you turn on the list, know these risks:

- Anyone with the management key can read the list.
- A part of a secret makes it easier to guess.
- On a CLIProxyAPI that other people use, the list also shows parts of their secrets.
- The operating system can still write the memory of CLIProxyAPI to swap or to a crash dump.

To undo, set `show_recent_secrets` to false or remove the key.
The plugin clears the list within seconds.
This does not undo a screen share or a screenshot that showed the list.

## Webhooks

The plugin can tell you when its state changes, so you do not have to watch the status page.
Add a webhook under `webhooks`, or on the **Webhooks** card of the Settings tab:

```yaml
secretguard:
  webhooks:
    - url: https://discord.com/api/webhooks/<id>/<token>
      format: discord
    - url: https://hooks.slack.com/services/<path>
      format: slack
      events: [protection_lost, protection_restored, secrets_sent_unchanged]
```

Each webhook has these fields:

| Field | Description |
|---|---|
| `url` | The URL of the webhook, with `https://` or `http://`. |
| `format` | `json` (default), `discord`, or `slack`. |
| `events` | The events to send. Without the key, the webhook gets every event, also the events of a later version. |

The plugin sends these events:

| Event | Severity | When |
|---|---|---|
| `protection_lost` | critical | The settings broke, so the plugin blocks every request. The message holds the error. |
| `protection_restored` | info | The settings work again. The message holds the number of requests that the plugin blocked in the meantime. |
| `secrets_sent_unchanged` | critical | A signed field, such as thinking text, held a secret, so the secret went to the model API unchanged. Rotate it. |
| `values_not_replaced` | warning | A value went to the model API without a placeholder, because only a [watch rule](#find-what-the-rules-miss) found it, its replace rule is off, or it is shorter than `min_length`. The plugin looks for these values only while `show_recent_secrets` is true. |
| `requests_blocked` | warning | The plugin blocked requests with bad JSON, a body that is too large, or an internal error. |
| `plugin_stopped` | warning | CLIProxyAPI stopped the plugin, or the last run ended without a shutdown, such as after a kill. |
| `memory_high` | warning | The memory of the plugin is at 90% or more of `memory_limit_mib`. |
| `memory_normal` | info | The memory of the plugin is below 75% of `memory_limit_mib` again. |

The plugin sends a change of state once.
It does not send `protection_lost` again while the settings stay broken, and the requests that it blocks then are not in `requests_blocked`.
It collects `secrets_sent_unchanged`, `values_not_replaced`, and `requests_blocked` for one minute, and sends one message for each.
It sends each secret and each value once per run of the plugin, also when every turn of a session sends it again.
It remembers the last 10,000 secrets and values for this.
A message lists at most 10 secrets or values, and counts the rest.

A stop without a shutdown, such as a kill, goes out when the plugin starts again.
At a shutdown, the plugin sends the stop and the events of the last minute, and waits at most 5 seconds for the webhooks.

### What a message holds

A message holds rule IDs, placeholders, field names such as `thinking`, key names such as `DB_PASSWORD`, counts, and times.
It never holds a secret or a part of one, also when `show_recent_secrets` is true.
To find the value behind a placeholder of a message, search for it in the list of [recent secrets](#recent-secrets).
This works only when `show_recent_secrets` was true when the request came: the list does not keep secrets from before it was on.
In the `json` format, each secret of `secrets_sent_unchanged` tells this in `in_recent_secrets`.
In every format, the **To do** line of the message sends you to the list only when the list was on for every secret of the message.
The list keeps at most 100 secrets that went unchanged, so it can drop an old one later.

The `json` format sends one object per event:

```json
{
  "type": "secrets_sent_unchanged",
  "severity": "critical",
  "time": "<RFC 3339 time>",
  "title": "1 secret sent to the model API unchanged",
  "text": "<the effect, in one line>",
  "action": "<what to do, or empty when there is nothing to do>",
  "plugin": "secretguard",
  "version": "<plugin version>",
  "host": "<host name of CLIProxyAPI>",
  "details": {
    "from": "<time of the first event>",
    "to": "<time of the message>",
    "count": 1,
    "secrets": [{ "rule": "gitleaks/github-pat", "placeholder": "[[SECRET_<ID>]]", "fields": ["thinking"], "in_recent_secrets": true }]
  }
}
```

Each message has the same parts: a title with the fact, one line about the effect, a **To do** line when you must act, and the facts.
The titles of `secrets_sent_unchanged`, `values_not_replaced`, and `requests_blocked` hold their count, and the titles of the memory events hold the share of the memory limit.
Other numbers, such as the requests that a stop cut, are in the facts.
The `discord` format sends an embed with mentions turned off.
The `slack` format sends blocks with a header, the facts, and the time.
Both chat formats show times in the time zone of each reader.

### Delivery

Each webhook has its own queue of 100 messages and sends them one at a time, apart from the requests.
A webhook that is slow or fails, such as one that is down, never holds up a request or another webhook.
Only a webhook with an invalid setting affects requests, see [The URL is a secret](#the-url-is-a-secret).
The plugin tries a message again after 2, 10, and 30 seconds when it cannot reach the webhook, when the webhook does not answer within 10 seconds, or when it answers 429 or 5xx.
It follows the `Retry-After` header of the webhook, in seconds or as a date, up to one minute.
It does not try again after another error, such as 404 for a deleted webhook, and it does not follow redirects.
When a queue is full, the plugin drops the new messages and counts them.

The Details card of the Overview tab shows each webhook with the messages that it sent, failed, and dropped, and the last error.
**Send a test message** on the Settings tab sends a test to the URL in the form, before you save it.

### The URL is a secret

The URL of a Discord or Slack webhook holds its token: anyone with the URL can post to the channel.

- The status page shows only the scheme and the host of each URL, such as `https://discord.com/…`.
- `config.yaml` keeps the whole URL. Anyone who can read `config.yaml` or the plugin settings through the Management API can read the URL.
- If a URL leaks, delete the webhook in Discord or Slack, make a new one, and save its URL in the settings. The old URL stops working at once.

A webhook with an invalid setting, such as a URL without `https://` or `http://` or an unknown format, is an error of the settings. The plugin then blocks every request until you fix it, as for any other setting.
A webhook that fails to deliver a message never blocks a request.
The Settings tab checks the webhooks before it saves.
While the settings have an error, the plugin keeps the last webhooks that worked, so they can tell you about the error.

## Configuration

Put these keys under `plugins.configs.secretguard` in the CLIProxyAPI `config.yaml`, or edit them on the [status page](#status-page).
All keys are optional.

| Key | Default | Description |
|---|---|---|
| `key_file` | none | File with the placeholder key: 64 or more hex characters. Without it, the plugin makes its own key. See [The placeholder key](#the-placeholder-key). |
| `max_body_bytes` | 1 GiB | Largest request body to scan, in bytes. The plugin blocks larger requests. |
| `min_length` | 8 | Shortest secret to replace, in characters. |
| `scan_cache_entries` | 200000 | Number of string values whose scan result is cached, so history that is sent again is not scanned again. |
| `memory_limit_mib` | 256 | Soft limit for the Go heap of the plugin. Above it, the plugin collects garbage more often. |
| `request_ttl_seconds` | 3600 | The plugin forgets a request with no completion after this idle time. |
| `show_recent_secrets` | false | Keep a list of recent secrets, with only their first and last characters, in memory for the status page. See [Recent secrets](#recent-secrets). |
| `rules` | see [Rules](#rules) | The rules that replace, allow, and watch values. |
| `webhooks` | none | The webhooks that get the events of the plugin. See [Webhooks](#webhooks). |

A configuration error does not stop CLIProxyAPI.
The plugin blocks every request until you fix the error, and each error response says what is wrong.

### Rules

`rules` has 3 sections, by what the plugin does with a value that a rule finds:

| Section | What the plugin does | Default rulesets |
|---|---|---|
| `replace` | It replaces the value with a placeholder, and restores it in the answers. | `gitleaks`, `secretguard` |
| `allow` | It never replaces the value, and does not list it in the recent secrets. The match of the allow rule must cover the whole value. | none |
| `watch` | It only lists the value in the recent secrets as **Not replaced**. Watch rules run only while `show_recent_secrets` is true. See [Find what the rules miss](#find-what-the-rules-miss). | `secretguard-watch` |

Allow rules come first: a value that an allow rule covers is not replaced and not watched.
The replace rules that are turned off also run as watch rules.

Each section has 2 keys:

- `rulesets`: a list of [gitleaks configurations](https://github.com/gitleaks/gitleaks#configuration) in TOML. Without the key, the section uses its default rulesets. An empty list turns them off.
- `extra`: a list of single rules in gitleaks terms, for a few rules of your own.

A ruleset has these fields:

| Field | Description |
|---|---|
| `name` | Small letters, digits, dots, dashes, and underscores. Each name must be unique across the 3 sections. `extra` is not allowed. |
| `toml` | The configuration: `[[rules]]` with an `id` and a `regex`, and optional `keywords`, `entropy`, `secretGroup`, and allowlists. The configuration-wide `[allowlist]` applies to the rules of this ruleset. `[extend]` is not supported: add the other configuration as its own ruleset. Up to 1 MiB. |
| `disabled` | The IDs of rules of this ruleset to turn off. Each ID must exist in the ruleset. |

3 rulesets come with the plugin.
A ruleset with one of these names and no `toml` uses the rules that come with the plugin, and gets new rules with a plugin update.
To change one, the **Edit a copy** button on the Settings tab fills in its TOML, and the ruleset then uses your copy.

| Name | Rules |
|---|---|
| `gitleaks` | The default configuration of the gitleaks version that the plugin is built with: 222 rules for the keys of many services. |
| `secretguard` | `sk-prefixed-key`, `jwt-any-boundary`, `url-credentials`, `private-key`, `google-oauth-client-secret`, `secret-hex64`, `password-assignment`, and `generic-assignment`. They find `sk-` keys, JWTs in URLs, passwords in connection URLs, PEM private keys (also cut ones), Google OAuth client secrets, 64 hex digits after a name with `secret` in it (such as Cloudflare R2 secret keys), passwords with a digit or a symbol after a password key name, and generated values after a key name that the gitleaks `generic-api-key` rule drops. |
| `secretguard-watch` | `assignment` finds a value after a key name that sounds like a secret. `high-entropy` finds long random strings. |

An extra rule has these fields:

| Field | Description |
|---|---|
| `id` | Rule ID, without a slash. Each ID must be unique across the 3 sections. |
| `regex` | Expression that matches the secret, or captures it in `secret_group`. |
| `secret_group` | Number of the capture group that holds the secret. 0 is the full match. |
| `keywords` | Words that must occur in the text before the expression runs. A rule without keywords runs on every string. |
| `entropy` | The rule drops values with a Shannon entropy at or below this value, from 0 to 8. |

Each rule also scans the text without some escapes and percent-encoding:

- Backslashes, in a run of any length, before `"`, `'`, `/`, `n`, `r`, or `t`, as in escaped JSON such as `{\"client_secret\":\"<value>\"}`.
- Backslashes before a line break or at the end of the text, as in a shell line continuation.
- `\u0000` to `\u007f` codes, such as `\u0026`.
- `%20` to `%7F` in a URL, such as `%3D`.

Other escapes, such as `\x41`, and percent-encoded bytes above `%7F` stay as they are.
A value found in the decoded text is replaced only when the text holds it unchanged.

The status page names each rule by its key: `<ruleset>/<rule ID>`, such as `gitleaks/github-pat`, or `extra/<rule ID>` for an extra rule.

This example turns off one gitleaks rule, adds a ruleset and an extra rule for in-house token formats, allows test keys, and keeps only your own watch rule:

```yaml
secretguard:
  enabled: true
  rules:
    replace:
      rulesets:
        - name: gitleaks
          disabled: [generic-api-key]
        - name: secretguard
        - name: company
          toml: |
            [[rules]]
            id = "internal-token"
            regex = '''\b(itk_[A-Za-z0-9]{32})\b'''
            keywords = ["itk_"]
            entropy = 3
      extra:
        - id: build-token
          regex: '\b(btk_[A-Za-z0-9]{24})\b'
          keywords: [btk_]
    allow:
      extra:
        - id: test-keys
          regex: 'sk-test-[A-Za-z0-9]+'
    watch:
      rulesets: []
      extra:
        - id: ticket-token
          regex: '\bTT-([A-Za-z0-9]{12,})'
          secret_group: 1
          keywords: [tt-]
```

Version 0.5.0 and earlier used the keys `allow`, `disabled_rules`, and `extra_rules`.
The plugin no longer reads them: a configuration with one of them is an error, and the plugin blocks every request until you move them under `rules`.

## Blocked requests

When the plugin cannot check a JSON request, it does not send the request.
It stops the request with one of these errors:

| Code | Status | Cause |
|---|---|---|
| `secretguard_malformed_json` | 400 | The request body is not valid JSON. |
| `secretguard_body_too_large` | 413 | The request body is larger than `max_body_bytes`. |
| `secretguard_internal` | 500 | The configuration is broken, for example the plugin cannot read or make its key, or the plugin had an internal error. |

The error body uses the API format of the client: OpenAI, Claude, or Gemini.
In the OpenAI format, `error.code` holds the code.
In every format, the message says why the plugin blocked the request.
This is the message when `key_file` names a file that is not there:

> secretguard blocked this request: internal error: secretguard is not configured: cannot read key_file /run/secrets/secretguard/key: no such file or directory

## Limitations

- **No protection when the plugin is not loaded.** If `plugins.enabled` is false, the file is in the wrong directory, or CLIProxyAPI is older than v8.1.27, CLIProxyAPI sends requests without the plugin. Check the `plugin registered` log line after each change, also after a CLIProxyAPI update.
- **Pattern-based detection.** A secret that no rule matches goes to the model API unchanged. Most rules need a key name before the value, so a password in prose, a password of letters only, or 64 hex digits without a name go through. Add [replace rules](#rules) for your own formats. The [watch rules](#find-what-the-rules-miss) show some of the values that the rules miss, but not all.
- **Signed fields stay unchanged.** Thinking text, signatures, and encrypted reasoning go to the model API as they are, because the provider checks their signatures. A secret in these fields usually comes from history that was sent before you installed the plugin. Start a new session to remove it.
- **Base64 data is not scanned.** Images and other base64 data go to the model API as they are.
- **Reasoning text keeps placeholders.** The plugin does not restore reasoning text in answers. Your client sees placeholders there, and the real values never go back into signed fields.
- **The model cannot use the value.** The model sees only the placeholder. For example, it cannot decode a JWT or check the strength of a password.
- **JSON bodies only.** Other bodies, such as multipart audio uploads for transcription, pass unchanged.
- **Other request plugins.** The plugin scans the request body before credential selection only. In CLIProxyAPI v8.1.18 to v8.1.27, the body after credential selection is the same body. This is safe only if no other plugin changes the request body after credential selection.
- **Memory use.** A scan holds about 3 copies of the request body. Set `max_body_bytes` below one third of the memory that is free for CLIProxyAPI.
- **Status page in Home mode.** When `home.enabled` is true, CLIProxyAPI does not serve plugin pages or the Management API, so the status page is not available.
- **The page itself is public.** CLIProxyAPI serves plugin pages without authentication. The page holds no data: everything it shows comes from the Management API, which needs the management key.
- **Webhook state starts again at each start.** After a restart, the plugin does not know which secrets and values it sent before, so it sends them once more. When a run with broken settings stops and the next run starts with working settings, no `protection_restored` goes out: the `plugin_stopped` message and the status page tell you about the start.
- **Recent secrets show only what the plugin found.** A secret that no rule and no watch rule matches is not in the list. Use **Test a text** on the Settings tab to check a value that is missing.

## Contributing

Report bugs and ask questions in [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues).
Do not put real secrets in an issue.
For the build, test, and project layout, read [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[AGPL-3.0-only](LICENSE)

If you change the plugin and run it in a CLIProxyAPI that other people use over a network, you must offer them the source code of your changed version.

The status page includes [uPlot](https://github.com/leeoniya/uPlot) 1.6.32 under the MIT license.
Its license is in [`gateway/web/vendor/uplot/LICENSE`](gateway/web/vendor/uplot/LICENSE), and the plugin serves it next to the page.
