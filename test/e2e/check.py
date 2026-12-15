#!/usr/bin/env python3
"""Client side of the end-to-end test. See run.sh.

Secrets are made at run time, so this file holds nothing a scanner would report.
It never prints a secret: failures name the check only.
"""
import json
import os
import random
import string
import sys
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:18317"
KEY = "e2e-client-key"
RECEIVED = os.path.join(os.environ["E2E_DIR"], "received")
ALNUM = string.ascii_letters + string.digits

rng = random.Random(7)
GITHUB = "gh" + "p_" + "".join(rng.choice(ALNUM) for _ in range(36))
AWS = "AK" + "IA" + "".join(rng.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") for _ in range(16))
SECRETS = [GITHUB, AWS]
PROMPT = f"deploy with token {GITHUB} and key id {AWS}"

failures = []


def check(name, ok):
    print(("PASS " if ok else "FAIL ") + name)
    if not ok:
        failures.append(name)


def post(path, body, extra_headers=None):
    data = body if isinstance(body, bytes) else json.dumps(body).encode()
    headers = {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json", "x-api-key": KEY,
               "anthropic-version": "2023-06-01"}
    headers.update(extra_headers or {})
    request = urllib.request.Request(BASE + path, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def received():
    names = sorted(os.listdir(RECEIVED), key=lambda name: int(name.split("-")[1].split(".")[0]))
    return [open(os.path.join(RECEIVED, name), "rb").read() for name in names]


def clear_received():
    for name in os.listdir(RECEIVED):
        os.remove(os.path.join(RECEIVED, name))


def no_secret(raw):
    return not any(secret.encode() in raw for secret in SECRETS)


def sse_events(raw):
    for line in raw.decode().splitlines():
        if line.startswith("data:"):
            payload = line[5:].strip()
            if payload and payload != "[DONE]":
                yield json.loads(payload)


def openai_request(stream):
    return {"model": "mock-model", "stream": stream, "messages": [{"role": "user", "content": PROMPT}]}


def test_openai():
    clear_received()
    status, body = post("/v1/chat/completions", openai_request(False))
    check("openai: status 200", status == 200)
    upstream = received()
    check("openai: upstream got one request", len(upstream) == 1)
    check("openai: upstream saw no secret", all(no_secret(raw) for raw in upstream))
    check("openai: upstream saw placeholders", all(b"[[SECRET_" in raw for raw in upstream))
    message = json.loads(body)["choices"][0]["message"]
    check("openai: answer restored", all(secret in message["content"] for secret in SECRETS))
    arguments = json.loads(message["tool_calls"][0]["function"]["arguments"])
    check("openai: tool arguments restored", all(secret in arguments["command"] for secret in SECRETS))

    status, _ = post("/v1/chat/completions", openai_request(False))
    second = received()
    check("openai: same request gives same upstream bytes", status == 200 and len(second) == 2 and second[0] == second[1])


def test_openai_stream():
    clear_received()
    status, body = post("/v1/chat/completions", openai_request(True))
    check("openai stream: status 200", status == 200)
    check("openai stream: upstream saw no secret", all(no_secret(raw) for raw in received()))
    text, arguments = "", ""
    for event in sse_events(body):
        for choice in event.get("choices", []):
            delta = choice.get("delta", {})
            text += delta.get("content") or ""
            for call in delta.get("tool_calls") or []:
                arguments += call.get("function", {}).get("arguments") or ""
    check("openai stream: answer restored", all(secret in text for secret in SECRETS) and "[[SECRET_" not in text)
    try:
        command = json.loads(arguments)["command"]
    except (ValueError, KeyError):
        command = ""
    check("openai stream: tool arguments restored and valid JSON", all(secret in command for secret in SECRETS))


def test_claude_stream():
    clear_received()
    request = {"model": "mock-model", "max_tokens": 100, "stream": True,
               "messages": [{"role": "user", "content": PROMPT}]}
    status, body = post("/v1/messages", request)
    check("claude stream: status 200", status == 200)
    check("claude stream: upstream saw no secret", all(no_secret(raw) for raw in received()))
    text, arguments = "", ""
    for event in sse_events(body):
        delta = event.get("delta", {})
        text += delta.get("text") or ""
        arguments += delta.get("partial_json") or ""
    check("claude stream: answer restored", all(secret in text for secret in SECRETS) and "[[SECRET_" not in text)
    try:
        command = json.loads(arguments)["command"]
    except (ValueError, KeyError):
        command = ""
    check("claude stream: tool arguments restored", all(secret in command for secret in SECRETS))


def test_responses():
    clear_received()
    request = {"model": "mock-model", "input": PROMPT}
    status, body = post("/v1/responses", request)
    check("responses: status 200", status == 200)
    check("responses: upstream saw no secret", all(no_secret(raw) for raw in received()))
    check("responses: answer restored", all(secret.encode() in body for secret in SECRETS))


def test_blocked(expect_message):
    clear_received()
    status, body = post("/v1/messages", {"model": "mock-model", "max_tokens": 10,
                                         "messages": [{"role": "user", "content": PROMPT}]})
    check(f"blocked: status {status} is 500", status == 500)
    check("blocked: upstream got nothing", received() == [])
    check("blocked: message names secretguard", expect_message.encode() in body)
    try:
        check("blocked: Claude error format", json.loads(body).get("type") == "error")
    except ValueError:
        check("blocked: Claude error format", False)


def test_own_key(again):
    key = os.path.join(os.environ["E2E_DIR"], "plugins", "data", "secretguard", "key")
    first = os.path.join(os.environ["E2E_DIR"], "own-key-first.json")
    check("own key: the plugin made a key file", os.path.isfile(key))
    if os.path.isfile(key):
        check("own key: the key file has mode 0600", oct(os.stat(key).st_mode & 0o777) == "0o600")
    test_openai()
    upstream = received()
    if not again:
        with open(first, "wb") as out:
            out.write(upstream[0])
    else:
        check("own key: placeholders stay the same after a restart", open(first, "rb").read() == upstream[0])


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "normal":
        test_openai()
        test_openai_stream()
        test_claude_stream()
        test_responses()
    elif mode == "broken-key":
        test_blocked("secretguard is not configured")
    elif mode in ("own-key", "own-key-again"):
        test_own_key(again=mode == "own-key-again")
    sys.exit(1 if failures else 0)
