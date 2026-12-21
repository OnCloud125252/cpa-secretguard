#!/usr/bin/env python3
"""Client side of the end-to-end test. See run.py.

Secrets are made at run time, so this file holds nothing a scanner would report.
It never prints a secret: failures name the check only.
"""
import collections
import concurrent.futures
import json
import os
import random
import re
import string
import sys
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:18317"
KEY = "e2e-client-key"
MANAGEMENT_KEY = "e2e-management-key"
PAGE = "/v0/resource/plugins/secretguard/dashboard"
STATUS = "/v0/management/secretguard/status"
RECENT = "/v0/management/secretguard/recent"
PLUGIN_CONFIG = "/v8/management/config/plugins/configs/secretguard"
RECEIVED = os.path.join(os.environ["E2E_DIR"], "received")
WEBHOOKS = os.path.join(os.environ["E2E_DIR"], "webhooks")
WEBHOOK_URL = "http://127.0.0.1:19999/webhook/e2e-token"
ALNUM = string.ascii_letters + string.digits

rng = random.Random(7)
GITHUB = "gh" + "p_" + "".join(rng.choice(ALNUM) for _ in range(36))
AWS = "AK" + "IA" + "".join(rng.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") for _ in range(16))
SECRETS = [GITHUB, AWS]
PROMPT = f"deploy with token {GITHUB} and key id {AWS}"
# A password that only a watch rule finds: the secret rules want a digit or a
# symbol in a password.
WATCH_PASSWORD = "dragondragonseven"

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


def management(method, path, body=None, key=MANAGEMENT_KEY, headers=None):
    data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
    all_headers = {"Content-Type": "application/json"}
    if key:
        all_headers["Authorization"] = f"Bearer {key}"
    all_headers.update(headers or {})
    request = urllib.request.Request(BASE + path, data=data, headers=all_headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, response.headers, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.headers, error.read()


def status():
    code, _, body = management("GET", STATUS)
    return json.loads(body) if code == 200 else None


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


def test_concurrent():
    # Many host threads call the plugin at once. On darwin/amd64 this checks the
    # goroutine switch of cmd/secretguard/bridge_darwin_amd64.c on each thread.
    clear_received()

    def one(index):
        status, body = post("/v1/chat/completions", openai_request(index % 2 == 0))
        return status if status != 200 or all(secret.encode() in body for secret in SECRETS) else "not restored"

    with concurrent.futures.ThreadPoolExecutor(32) as pool:
        results = collections.Counter(pool.map(one, range(256)))
    print(f"concurrent: results {dict(results)}")
    check("concurrent: 256 requests on 32 threads restored", results == {200: 256})
    check("concurrent: upstream saw no secret", all(no_secret(raw) for raw in received()))


def test_page():
    code, headers, body = management("GET", PAGE, key=None)
    check("page: served without a key", code == 200 and b"js/main.js" in body)
    check("page: content security policy", "script-src 'self'" in (headers.get("Content-Security-Policy") or ""))
    code, headers, _ = management("GET", PAGE.replace("/dashboard", "/js/main.js"), key=None)
    check("page: module script type", code == 200 and (headers.get("Content-Type") or "").startswith("text/javascript"))
    code, _, _ = management("GET", PAGE.replace("/dashboard", "/demo/mock.js"), key=None)
    check("page: the demo is not in the plugin", code == 404)


def test_status():
    code, _, _ = management("GET", STATUS, key=None)
    check("status: needs the management key", code == 401)
    code, _, raw = management("GET", STATUS)
    current = json.loads(raw) if code == 200 else {}
    counters = current.get("counters", {})
    check("status: answers with the key", code == 200 and current.get("config", {}).get("ok") is True)
    check("status: counted the scanned requests", counters.get("requests_scanned", 0) >= 5 and counters.get("requests_with_secrets", 0) >= 5)
    hits = sum(rule["hits"] for rule in current.get("rules", []))
    check("status: rule hits add up to secrets replaced", hits == counters.get("secrets_replaced") and hits > 0)
    check("status: counted restored placeholders", counters.get("restored_response", 0) > 0 and counters.get("restored_stream", 0) > 0)
    check("status: holds no secret", no_secret(raw))
    code, _, raw = management("GET", STATUS + "?range=120")
    short = json.loads(raw) if code == 200 else {}
    check("status: range limits the history", code == 200 and len(short.get("history", {}).get("requests_scanned", [])) <= 2)
    code, _, _ = management("GET", STATUS + "?range=day")
    check("status: a bad range is refused", code == 400)
    check("status: memory and limit", current.get("memory", {}).get("memory_bytes", 0) > 0 and current["memory"].get("memory_limit_bytes") == 256 << 20)

    bad_rules = {"rules": {
        "allow": {"extra": [{"id": "x", "regex": "("}]},
        "replace": {"rulesets": [{"name": "gitleaks", "disabled": ["no-such-rule"]}]},
    }}
    code, _, raw = management("POST", "/v0/management/secretguard/validate", bad_rules)
    result = json.loads(raw) if code == 200 else {}
    fields = sorted(error["field"] for error in result.get("errors", []))
    check("validate: names the bad fields", result.get("ok") is False and "rules.allow.extra.0.regex" in fields and "rules.replace.rulesets.0.disabled.0" in fields)
    code, _, raw = management("POST", "/v0/management/secretguard/validate", {"disabled_rules": ["generic-api-key"]})
    check("validate: refuses a removed key", code == 200 and json.loads(raw).get("ok") is False)

    code, _, raw = management("POST", "/v0/management/secretguard/test", {"settings": {}, "value": "token " + GITHUB})
    result = json.loads(raw) if code == 200 else {}
    rules = [finding["rule"] for finding in result.get("findings", []) if finding.get("replaced")]
    check("test: finds the secret with the saved rules", result.get("ok") is True and "gitleaks/github-pat" in rules)


def save_setting(name, value):
    """Saves one plugin setting through the Management API and waits until the
    plugin applies it. It returns the applied config status, or None."""
    code, headers, raw = management("GET", PLUGIN_CONFIG)
    if code != 200:
        return None
    before = status()["config"]["generation"]
    config = json.loads(raw)
    if value is None:
        config.pop(name, None)
    else:
        config[name] = value
    code, _, _ = management("PUT", PLUGIN_CONFIG, config, headers={"If-Match": headers.get("ETag")})
    if code != 200:
        return None
    for _ in range(30):
        current = status()["config"]
        if current["generation"] > before:
            return current
        time.sleep(1)
    return None


def test_save_applies():
    code, headers, raw = management("GET", PLUGIN_CONFIG)
    etag = headers.get("ETag")
    check("save: config has a version", code == 200 and bool(etag))
    value = json.loads(raw)
    value["min_length"] = 9
    code, _, _ = management("PUT", PLUGIN_CONFIG, value, headers={"If-Match": "\"stale\""})
    check("save: a stale version is refused", code == 412)
    applied = save_setting("min_length", 9)
    check("save: the plugin applies it without a restart", applied is not None and applied["effective"]["min_length"] == 9)


def test_rules():
    code, _, body = management("GET", "/v0/management/secretguard/rulesets/bundled?name=secretguard")
    check("rules: the page can read a bundled ruleset", code == 200 and b'id = "sk-prefixed-key"' in body)
    token = "itk_" + "".join(rng.choice(ALNUM) for _ in range(32))
    toml = "[[rules]]\nid = \"internal-token\"\nregex = '''\\b(itk_[A-Za-z0-9]{32})\\b'''\nkeywords = [\"itk_\"]\n"
    rules = {
        "replace": {"rulesets": [{"name": "gitleaks"}, {"name": "secretguard"}, {"name": "company", "toml": toml}]},
        "watch": {"rulesets": []},
    }
    applied = save_setting("rules", rules)
    check("rules: the plugin applies an own ruleset", applied is not None and applied["ok"] is True)
    code, _, raw = management("GET", PLUGIN_CONFIG)
    check("rules: config.yaml keeps the TOML and an empty list", code == 200 and json.loads(raw).get("rules") == rules)
    clear_received()
    post("/v1/chat/completions", {"model": "mock-model", "messages": [{"role": "user", "content": "use " + token}]})
    upstream = received()
    check("rules: the own ruleset replaces its token", bool(upstream) and all(token.encode() not in body for body in upstream))
    rule = next((rule for rule in (status() or {}).get("rules", []) if rule["id"] == "company/internal-token"), {})
    check("rules: the status names the rule by its ruleset", rule.get("ruleset") == "company" and rule.get("hits", 0) >= 1)
    save_setting("rules", None)


def recent():
    code, _, raw = management("GET", RECENT)
    return (json.loads(raw) if code == 200 else None), raw


def test_recent_secrets():
    code, _, _ = management("GET", RECENT, key=None)
    check("recent: needs the management key", code == 401)
    listed, _ = recent()
    check("recent: off by default, with no list", listed is not None and listed["enabled"] is False and listed["items"] == [])

    applied = save_setting("show_recent_secrets", True)
    check("recent: the setting applies", applied is not None and applied["effective"]["show_recent_secrets"] is True)
    post("/v1/chat/completions", openai_request(False))
    # The thinking block is signed, so the plugin sends it unchanged.
    post("/v1/messages", {"model": "mock-model", "max_tokens": 10, "messages": [
        {"role": "user", "content": PROMPT},
        {"role": "assistant", "content": [{"type": "thinking", "thinking": "the token is " + GITHUB, "signature": "sig"},
                                          {"type": "text", "text": "ok"}]},
        {"role": "user", "content": "go on"},
    ]})
    listed, raw = recent()
    items = {item["rule"]: item for item in (listed or {}).get("items", [])}
    github, aws = items.get("gitleaks/github-pat", {}), items.get("gitleaks/aws-access-token", {})
    check("recent: lists each secret once", listed is not None and listed["enabled"] is True and len(listed["items"]) == 2)
    check("recent: holds no whole secret", no_secret(raw))
    check("recent: shows the ends only", github.get("head") == GITHUB[:4] and github.get("tail") == GITHUB[-4:] and github.get("length") == 40)
    check("recent: counts the requests", github.get("requests") == 2)
    minute = int(time.time()) // 60 * 60
    code, _, raw_window = management("GET", RECENT + f"?from={minute - 60}&to={minute + 60}")
    marked = {item["rule"]: item.get("in_window") for item in (json.loads(raw_window).get("items", []) if code == 200 else [])}
    code, _, raw_before = management("GET", RECENT + "?from=0&to=60")
    before = [item.get("in_window") for item in (json.loads(raw_before).get("items", []) if code == 200 else [])]
    check("recent: marks the secrets of a pinned minute", marked.get("gitleaks/github-pat") is True and before == [False, False])
    check("recent: has a start and a limit for each kind", listed is not None and listed.get("since") is not None and listed.get("limits", {}).get("replaced") == 300)
    check("recent: marks the secret in a signed field", github.get("exposed") is True and aws.get("exposed") is False)
    check("recent: names the signed field", github.get("exposed_in") == ["thinking"] and aws.get("exposed_in") == [])
    current = status() or {}
    summary = current.get("recent_secrets", {})
    check("recent: the status counts the list", summary.get("enabled") is True and summary.get("count") == 2 and summary.get("exposed") == 1 and summary.get("not_replaced") == 0)
    check("status: counts the request sent unchanged", current.get("counters", {}).get("requests_exposed", 0) >= 1)

    code, _, raw = management("POST", RECENT + "/forget", {"id": aws.get("id", "")})
    after = json.loads(raw) if code == 200 else {}
    check("recent: forget removes one secret", [item["rule"] for item in after.get("items", [])] == ["gitleaks/github-pat"])

    # A value that only a watch rule finds goes upstream unchanged and shows as
    # not replaced, with its key name.
    password = WATCH_PASSWORD
    clear_received()
    post("/v1/chat/completions", {"model": "mock-model", "messages": [{"role": "user", "content": "DB_PASSWORD=" + password}]})
    check("watch: the value goes upstream unchanged", any(password.encode() in raw for raw in received()))
    listed, raw = recent()
    watched = [item for item in (listed or {}).get("items", []) if item.get("not_replaced")]
    check("watch: the list shows it as not replaced", len(watched) == 1 and watched[0]["rule"] == "secretguard-watch/assignment" and watched[0]["context"] == "DB_PASSWORD")
    check("watch: the list holds no whole value", password.encode() not in raw)
    code, _, _ = management("POST", RECENT + "/dismiss", {"id": watched[0]["id"] if watched else ""})
    check("watch: not a secret removes it", code == 200 and not any(item.get("not_replaced") for item in (recent()[0] or {}).get("items", [])))

    save_setting("show_recent_secrets", None)
    listed, _ = recent()
    check("recent: turning it off clears the list", listed is not None and listed["enabled"] is False and listed["items"] == [])


def webhook_events():
    """Returns the raw bodies and the decoded events that the webhook got, oldest first."""
    names = sorted(os.listdir(WEBHOOKS), key=lambda name: int(name.split("-")[1].split(".")[0]))
    raws = [open(os.path.join(WEBHOOKS, name), "rb").read() for name in names]
    return raws, [json.loads(raw) for raw in raws]


def wait_for_event(match, seconds=20):
    """Waits until the webhook got an event that match accepts, and returns it."""
    for _ in range(seconds * 4):
        for event in webhook_events()[1]:
            if match(event):
                return event
        time.sleep(0.25)
    return None


def clear_webhooks():
    for name in os.listdir(WEBHOOKS):
        os.remove(os.path.join(WEBHOOKS, name))


def test_webhooks():
    current = status() or {}
    webhooks = current.get("webhooks", [])
    check("webhooks: the status lists the webhook by its host", len(webhooks) == 1 and webhooks[0]["url"] == "http://127.0.0.1:19999/…")
    check("webhooks: the status tells that the webhook shows masked values", len(webhooks) == 1 and webhooks[0].get("show_masked_values") is True)
    code, _, raw = management("GET", STATUS)
    check("webhooks: the status holds no token", code == 200 and b"e2e-token" not in raw)

    code, _, raw = management("POST", "/v0/management/secretguard/webhooks/test", {"url": WEBHOOK_URL, "format": "slack"})
    check("webhooks: the test message is sent", code == 200 and json.loads(raw).get("ok") is True)
    test = wait_for_event(lambda event: event.get("text") == "Test message")
    check("webhooks: the webhook got the test message in the Slack format", test is not None and test["blocks"][0]["type"] == "header")
    code, _, raw = management("POST", "/v0/management/secretguard/webhooks/test", {"url": WEBHOOK_URL.replace("e2e-token", "deleted-token")})
    answer = json.loads(raw) if code == 200 else {}
    check("webhooks: a refused test names the answer", answer.get("ok") is False and "404" in answer.get("error", "") and b"deleted-token" not in raw)

    # A blocked request goes out in the batch of its minute, or at the
    # shutdown. The broken-key check reads it.
    post("/v1/chat/completions", b'{"model": "mock-model", "messages": [')


def test_webhook_events_of_the_first_run():
    stopped = wait_for_event(lambda event: event.get("type") == "plugin_stopped" and event["details"].get("clean") is True)
    check("webhooks: the shutdown sent plugin_stopped", stopped is not None)
    lost = wait_for_event(lambda event: event.get("type") == "protection_lost")
    check("webhooks: the missing key sent protection_lost", lost is not None and "key_file" in lost["details"].get("error", "") and lost["severity"] == "critical")
    unchanged = wait_for_event(lambda event: event.get("type") == "secrets_sent_unchanged")
    secrets = (unchanged or {}).get("details", {}).get("secrets", [])
    check("webhooks: the secret in a signed field sent secrets_sent_unchanged",
          any(secret["rule"] == "gitleaks/github-pat" and secret["fields"] == ["thinking"] and secret["placeholder"].startswith("[[SECRET_") for secret in secrets))
    missed = wait_for_event(lambda event: event.get("type") == "values_not_replaced")
    values = (missed or {}).get("details", {}).get("values", [])
    check("webhooks: the watch value sent values_not_replaced", any(value["key_name"] == "DB_PASSWORD" for value in values))
    check("webhooks: values_not_replaced names the watch value by a short ID",
          any(value["key_name"] == "DB_PASSWORD" and re.fullmatch("[A-Z2-7]{8}", value.get("id", "")) for value in values))
    password_ends = {"head": WATCH_PASSWORD[:2], "tail": WATCH_PASSWORD[-2:], "length": len(WATCH_PASSWORD)}
    check("webhooks: a webhook with show_masked_values gets the ends of the watch value",
          any(value["key_name"] == "DB_PASSWORD" and value.get("masked") == password_ends for value in values))
    check("webhooks: a webhook with show_masked_values gets the ends of the secret in a signed field",
          any(secret["rule"] == "gitleaks/github-pat" and len(secret.get("masked", {}).get("head", "")) == 4 for secret in secrets))
    blocked = wait_for_event(lambda event: event.get("type") == "requests_blocked")
    check("webhooks: the bad JSON sent requests_blocked", (blocked or {}).get("details", {}).get("by_code", {}).get("secretguard_malformed_json", 0) >= 1)
    raws, _ = webhook_events()
    check("webhooks: no event holds a secret", all(no_secret(raw) and WATCH_PASSWORD.encode() not in raw for raw in raws))
    clear_webhooks()


def test_webhook_unclean_stop():
    stopped = wait_for_event(lambda event: event.get("type") == "plugin_stopped" and event["details"].get("clean") is False)
    check("webhooks: the next start sent the stop without a shutdown", stopped is not None and stopped["title"] == "Ended without a shutdown")


def test_stops(clean):
    stops = (status() or {}).get("stops", {})
    items = stops.get("items", [])
    check("stops: history is available", stops.get("error") == "" and len(items) >= 1)
    if items:
        check("stops: newest stop is " + ("clean" if clean else "unclean"), items[0]["clean"] is clean)


def test_trends_kept():
    # Each run saves its trends in the runs directory, and the next run takes
    # them over. The requests of the first run must still be there.
    runs = os.path.join(os.environ["E2E_DIR"], "plugins", "data", "secretguard", "runs")
    scanned = 0
    for name in os.listdir(runs) if os.path.isdir(runs) else []:
        if name.endswith(".data"):
            try:
                trends = json.load(open(os.path.join(runs, name))).get("trends", {})
                for history in (trends.get("minutes", {}), trends.get("hours", {})):
                    scanned = max(scanned, sum(history.get("requests_scanned", [])))
            except (OSError, ValueError):
                pass
    check("trends: the requests of earlier runs are kept", scanned >= 5)
    history = (status() or {}).get("history", {})
    check("trends: the status lists the time without a run", isinstance(history.get("stopped"), list))
    code, _, raw = management("GET", "/v0/management/secretguard/status?range=" + str(30 * 86400))
    hourly = json.loads(raw).get("hourly_history", {}) if code == 200 else {}
    # The test runs for minutes: the hour history ends with the last complete
    # hour, so it can be empty.
    check("trends: a 30-day range has the hour history", hourly.get("interval_seconds") == 3600 and isinstance(hourly.get("requests_scanned"), list))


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
    # Windows has no Unix modes: the key file gets the access list of its directory.
    if os.path.isfile(key) and os.name != "nt":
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
        test_concurrent()
        test_page()
        test_status()
        test_save_applies()
        test_rules()
        test_recent_secrets()
        test_webhooks()
    elif mode == "broken-key":
        test_blocked("secretguard is not configured")
        test_webhook_events_of_the_first_run()
        test_stops(clean=True)
        test_trends_kept()
    elif mode in ("own-key", "own-key-again"):
        test_own_key(again=mode == "own-key-again")
        test_stops(clean=True)
    elif mode == "after-kill":
        test_stops(clean=False)
        test_webhook_unclean_stop()
        test_trends_kept()
    sys.exit(1 if failures else 0)
