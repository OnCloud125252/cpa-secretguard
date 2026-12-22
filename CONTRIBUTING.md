# Contributing to SecretGuard

Report bugs and ask questions in [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues).
Do not put real secrets in an issue, a test, or a commit.
Tests make secret-shaped values at run time, so the repository holds nothing that a secret scanner reports.

## Requirements

| Tool | Version | Used for |
|---|---|---|
| Go | 1.26.10 or later | Unit tests and native builds |
| C compiler | any that cgo supports | The plugin is a C shared library |
| Docker | any | The Linux build |
| Python | 3.10 or later | Packaging and the end-to-end test |
| Node.js | 22 or later | The unit tests of the status page |
| uv | any | The icon script |
| librsvg (`rsvg-convert`) and ImageMagick 7 (`magick`) | any | The PNG and ICO files of the icon |

## Build and test

Run these commands in the repository root.

| Command | What it does |
|---|---|
| `go test ./...` | Runs the unit tests. |
| `go vet ./...` | Runs the Go static checks. |
| `(cd gateway/web && node --test)` | Runs the unit tests of the status page. They need no packages. |
| `docker build --platform linux/<arch> --output dist .` | Builds `dist/secretguard-v<version>.so` and `dist/SHA256SUMS` on manylinux2014. The build fails if the library needs a glibc newer than 2.17. |
| `CGO_ENABLED=1 MACOSX_DEPLOYMENT_TARGET=13.0 go build -trimpath -buildmode=c-shared -ldflags='-s -w' -o dist/secretguard.dylib ./cmd/secretguard` | Builds the plugin on macOS. On Windows, run it in Git Bash with `-o dist/secretguard.dll`. |
| `python3 scripts/package.py <library> <goos> <goarch> release` | Packages a build as the plugin store zip in `release/`, with a `.sha256` file. |
| `python3 test/e2e/run.py release/<zip>` | Runs the plugin from a store zip in CLIProxyAPI with a mock model API. It runs on the platform of the zip. |
| `shellcheck scripts/*.sh install.sh` | Checks the shell scripts. |
| `uv run scripts/icon.py` | Draws the icon and the wordmark, and writes the SVG, PNG, ICO, and animated GIF files to `docs/images/icon/`. It downloads JetBrains Mono v2.304 and checks its SHA-256. |

On Windows, run the Python scripts with `python` instead of `python3`.

The end-to-end test downloads the CLIProxyAPI v8.1.27 release for the platform, checks it against its `checksums.txt`, and keeps it in `test/e2e/.cache`.
It installs the plugin from the zip as the plugin store does, and runs CLIProxyAPI and the mock model API as local processes on ports 18317 and 19999.
It prints one `PASS` or `FAIL` line per check and exits with status 1 if a check fails.
It also reads the status page, saves a setting through the Management API, and restarts CLIProxyAPI four times:

- With a `key_file` that is not there. Every request must be blocked, the stop history must show a shutdown, and the trends must keep the requests of the run before.
- Without `key_file`. The plugin must make its own key and redact requests. On Linux and macOS, the key must have mode 0600.
- Again without `key_file`. The placeholders must stay the same.
- After a kill. The stop history must show a stop without a shutdown, and the trends must still hold the requests of the first run.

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
| [`metrics`](metrics) | The counts and the minute history for the status page, with the history of earlier runs. |
| [`runs`](runs) | The stop history, and the data that each run passes to the next, such as the trends. Both last across restarts. |
| [`notify`](notify) | The webhook events, their JSON, Discord, and Slack formats, and the queue of each webhook. |
| [`recent`](recent) | The list of recent secrets for the status page, with the first and last characters of each value. |
| [`redact`](redact) | JSON scanning, placeholders, request edits, restore, and error responses. |
| [`detect`](detect) | The rulesets and extra rules of the 3 sections, compiled into one gitleaks detector per section, and the bundled rulesets in `detect/rulesets`. |
| [`test/e2e`](test/e2e) | The end-to-end test. |

## Release a version

The version lives in one place: `Version` in [`gateway/plugin.go`](gateway/plugin.go).
Do not change it by hand. `scripts/release.sh` sets it.
Every release has a `CHANGELOG.md` entry, and the GitHub release shows that entry.

1. Add a `## [<version>] - <YYYY-MM-DD>` section at the top of [`CHANGELOG.md`](CHANGELOG.md), below the intro.
   Write only changes that a user can see, under `### Added`, `### Changed`, `### Fixed`, `### Removed`, or `### Docs`.
2. Add a `[<version>]: <compare-url>` link at the bottom of `CHANGELOG.md`.
3. Commit and push `main`.
   Run `gh workflow run build.yaml --ref main`, and wait until the `build` workflow passes on all 6 platforms.
4. Run the release script. Add `--dry-run` to run every check and print the plan without a change.

   ```sh
   scripts/release.sh <MAJOR.MINOR.PATCH>
   ```

The script refuses to start unless the branch is `main`, the working tree is clean, `main` agrees with its upstream, the tag is new, `CHANGELOG.md` has the section, and `go vet` and `go test` pass.
It then sets the version, commits `release v<version>`, tags `v<version>`, and pushes both.

A version with a `-`, such as `1.0.0-rc.1`, is a prerelease.
The plugin store installs only the latest release, so it does not install a prerelease.

Pick the version:

- Patch for a fix only.
- Minor for new behavior that a user can see, such as a new setting.
- Major for a change that breaks a user setup.

## Continuous integration

[`.github/workflows/build.yaml`](.github/workflows/build.yaml) runs on each pull request, on each tag `v*`, and when you start it by hand with `gh workflow run build.yaml --ref <branch>`.
It does not run on a push to a branch.
It runs one job per platform, each on a runner of that platform:

| Platform | Runner | Build |
|---|---|---|
| linux/amd64 | `ubuntu-24.04` | Docker, manylinux2014 |
| linux/arm64 | `ubuntu-24.04-arm` | Docker, manylinux2014 |
| darwin/amd64 | `macos-15-intel` | Go, macOS 13 target |
| darwin/arm64 | `macos-15` | Go, macOS 13 target |
| windows/amd64 | `windows-2025` | Go |
| windows/arm64 | `windows-11-arm` | Go |

Each job runs `go vet` and the Go unit tests, builds the plugin, packages the store zip, and runs the end-to-end test on that zip.
On darwin/amd64, every Go runtime keeps its current goroutine at the same thread-local slot, `%gs:0x30`.
CLIProxyAPI is a Go program too, so [`cmd/secretguard/bridge_darwin_amd64.c`](cmd/secretguard/bridge_darwin_amd64.c) switches that slot to the plugin runtime at each call and back after it.
The end-to-end test sends 256 requests at once, so that many threads cross the switch.

The push of a tag also starts the release job.
It refuses a tag that `main` does not hold, or that does not match the version.
After all 6 jobs pass, it publishes:

- The GitHub release, with the `CHANGELOG.md` section followed by the notes that GitHub generates.
- `secretguard_<version>_<goos>_<goarch>.zip` for the 6 platforms, each with only `secretguard.<so|dylib|dll>` at its root, and `checksums.txt` for all of them. This is the format of the CLIProxyAPI plugin store.
- A build provenance attestation for each zip file. Check it with `gh attestation verify <zip> -R OnCloud125252/cpa-secretguard`.
- The installer image `ghcr.io/oncloud125252/cpa-secretguard:<version>`, which copies the linux/amd64 plugin into a plugin directory.
