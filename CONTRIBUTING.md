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
| `trash` | any | Cleanup in the end-to-end test |

## Build and test

Run these commands in the repository root.

| Command | What it does |
|---|---|
| `go test ./...` | Runs the unit tests. |
| `go vet ./...` | Runs the Go static checks. |
| `docker build --platform linux/amd64 --output dist .` | Runs the unit tests, then builds `dist/secretguard-v<version>.so` and `dist/SHA256SUMS` on Debian bookworm, the base of the CLIProxyAPI image. |
| `bash test/e2e/run.sh` | Runs the plugin from `dist/` in CLIProxyAPI with a mock model API. Build first. |
| `shellcheck test/e2e/run.sh` | Checks the shell script. |

The end-to-end test prints one `PASS` or `FAIL` line per check and exits with status 1 if a check fails.
It also restarts CLIProxyAPI without a key file and checks that every request is blocked.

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
| [`gateway`](gateway) | The plugin RPC calls, the configuration, and the mapping of each request from its first hook to its completion. |
| [`redact`](redact) | JSON scanning, placeholders, request edits, restore, and error responses. |
| [`detect`](detect) | The gitleaks rules, the built-in rules, and the private key detector. |
| [`test/e2e`](test/e2e) | The end-to-end test. |

## Release a version

1. Change `Version` in [`gateway/plugin.go`](gateway/plugin.go). The library file name must match it.
2. Build with Docker and run the end-to-end test.
3. Change the version in the file names in [`README.md`](README.md).
