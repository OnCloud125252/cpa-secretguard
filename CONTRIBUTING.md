# Contributing to cpa-secretguard

Report bugs and ask questions in [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues).
Do not put real secrets in an issue, a test, or a commit.
Tests make secret-shaped values at run time, so the repository holds nothing that a secret scanner reports.

## Requirements

| Tool | Version | Used for |
|---|---|---|
| Go | 1.26.10 or later | Unit tests and native builds |
| C compiler | any that cgo supports | The plugin is a C shared library |
| Docker | with Compose | The linux/amd64 build and the end-to-end test |
| Python | 3 | The client side of the end-to-end test |
| Node.js | 22 or later | The unit tests of the status page |
| `trash` | any | Cleanup in the end-to-end test |

## Build and test

Run these commands in the repository root.

| Command | What it does |
|---|---|
| `go test ./...` | Runs the unit tests. |
| `go vet ./...` | Runs the Go static checks. |
| `(cd gateway/web && node --test)` | Runs the unit tests of the status page. They need no packages. |
| `docker build --platform linux/amd64 --output dist .` | Runs the unit tests, then builds `dist/secretguard-v<version>.so` and `dist/SHA256SUMS` on Debian bookworm, the base of the CLIProxyAPI image. |
| `bash test/e2e/run.sh` | Runs the plugin from `dist/` in CLIProxyAPI with a mock model API. Build first. |
| `shellcheck test/e2e/run.sh scripts/*.sh` | Checks the shell scripts. |

The end-to-end test prints one `PASS` or `FAIL` line per check and exits with status 1 if a check fails.
It also reads the status page, saves a setting through the Management API, and restarts CLIProxyAPI four times:

- With a `key_file` that is not there. Every request must be blocked, and the stop history must show a shutdown.
- Without `key_file`. The plugin must make its own key with mode 0600 and redact requests.
- Again without `key_file`. The placeholders must stay the same.
- After a kill. The stop history must show a stop without a shutdown.

## Work on the status page

The page is in [`gateway/web`](gateway/web): plain JavaScript modules and CSS, with no build step.
The plugin embeds the page files with `go:embed` and serves them as CLIProxyAPI plugin resources.
The `demo` and `test` directories and `package.json` are not in the plugin.

To see the page without CLIProxyAPI, serve `gateway/web` and open the demo:

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory gateway/web
```

Then open `http://127.0.0.1:8765/demo/index.html`.
The demo answers with sample data from `demo/mock.js`, and its banner lists URL options for error cases.
When you change the answers of the Management API in Go, change `demo/mock.js` to match.

The page runs under a Content Security Policy that allows files of its own origin only.
Do not add inline scripts, inline `style` attributes, or files from other origins.
Set styles in CSS files, or through `element.style` in JavaScript.
Each new file must be in the `go:embed` list in [`gateway/management.go`](gateway/management.go). `TestEveryLinkedAssetIsServed` fails when a linked file is missing.

## Replay real sessions

`cmd/replay` sends the requests in [pi](https://github.com/earendil-works/pi) session logs through the redactor.
It reports detections, blocked requests, prompt cache breaks, restore failures, and timing.
It prints counts and value shapes only, never a detected value.

```sh
go run ./cmd/replay -sessions ~/.pi/agent/sessions -every 10
```

| Flag | Default | Description |
|---|---|---|
| `-sessions` | none | Directory with `.jsonl` session files. Required. |
| `-workers` | 8 | Sessions processed in parallel. |
| `-every` | 1 | Process every n-th session file, for a spread sample. |

## Project layout

| Path | Contents |
|---|---|
| [`cmd/secretguard`](cmd/secretguard) | The C entry points that CLIProxyAPI loads. |
| [`cmd/replay`](cmd/replay) | The session replay tool. |
| [`gateway`](gateway) | The plugin RPC calls, the configuration, the mapping of each request from its first hook to its completion, and the Management API routes. |
| [`gateway/web`](gateway/web) | The status page, its unit tests, and its demo. |
| [`metrics`](metrics) | The counts and the minute history for the status page. |
| [`runs`](runs) | The stop history, which lasts across restarts. |
| [`redact`](redact) | JSON scanning, placeholders, request edits, restore, and error responses. |
| [`detect`](detect) | The gitleaks rules, the built-in rules, and the private key detector. |
| [`test/e2e`](test/e2e) | The end-to-end test. |

## Release a version

The version lives in one place: `Version` in [`gateway/plugin.go`](gateway/plugin.go).
Do not change it by hand. `scripts/release.sh` sets it.
Every release has a `CHANGELOG.md` entry, and the GitHub release shows that entry.

1. Add a `## [<version>] - <YYYY-MM-DD>` section at the top of [`CHANGELOG.md`](CHANGELOG.md), below the intro.
   Write only changes that a user can see, under `### Added`, `### Changed`, `### Fixed`, `### Removed`, or `### Docs`.
2. Add a `[<version>]: <compare-url>` link at the bottom of `CHANGELOG.md`.
3. Build with Docker and run the end-to-end test.
4. Commit and push `main`.
5. Run the release script. Add `--dry-run` to run every check and print the plan without a change.

   ```sh
   scripts/release.sh <MAJOR.MINOR.PATCH>
   ```

The script refuses to start unless the branch is `main`, the working tree is clean, `main` agrees with its upstream, the tag is new, `CHANGELOG.md` has the section, and `go vet` and `go test` pass.
It then sets the version, commits `release v<version>`, tags `v<version>`, and pushes both.

The push of the tag starts [`.github/workflows/release.yaml`](.github/workflows/release.yaml).
The workflow refuses a tag that `main` does not hold, or that does not match the version.
It builds and tests the plugin, and publishes:

- The GitHub release, with the `CHANGELOG.md` section followed by the notes that GitHub generates.
- `secretguard_<version>_linux_amd64.zip` with `secretguard.so` at its root, and `checksums.txt`. This is the format of the CLIProxyAPI plugin store.
- A build provenance attestation for the zip file. Check it with `gh attestation verify <zip> -R OnCloud125252/cpa-secretguard`.
- The installer image `ghcr.io/oncloud125252/cpa-secretguard:<version>`, which copies the plugin into a plugin directory.

A version with a `-`, such as `1.0.0-rc.1`, is a prerelease.
The plugin store installs only the latest release, so it does not install a prerelease.

Pick the version:

- Patch for a fix only.
- Minor for new behavior that a user can see, such as a new setting.
- Major for a change that breaks a user setup.
