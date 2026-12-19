#!/usr/bin/env python3
"""Mock model API for the end-to-end test.

It saves each request body it receives to <dir>/received-<n>.json, so the test
can check what left CLIProxyAPI. It is also the webhook of the plugin: it saves
each POST to /webhook/<token> to <webhook dir>/webhook-<n>.json, and answers
404 for another token, as a deleted webhook does. It answers in the OpenAI Chat Completions
format. The answer repeats every placeholder found in the request, so the test
can check that the plugin restores them. Streamed answers are cut into 3-byte
pieces, so placeholders are split across chunks.

Usage: mock_upstream.py <dir> <webhook dir>
"""
import json
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RECEIVED = sys.argv[1]
WEBHOOKS = sys.argv[2]
WEBHOOK_PATH = "/webhook/e2e-token"
PORT = 19999
PLACEHOLDER = re.compile(r"\[\[SECRET_(?:[A-Z2-7]{24}|[A-Z2-7]{8})\]\]")
counter = 0
webhook_counter = 0


def chunk(model, delta, finish=None):
    return {"id": "mock", "object": "chat.completion.chunk", "created": 0, "model": model,
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_json(self, value):
        body = json.dumps(value).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.send_json({"object": "list", "data": [{"id": "mock-model", "object": "model"}]})

    def do_POST(self):
        global counter, webhook_counter
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self.path.startswith("/webhook/"):
            if self.path != WEBHOOK_PATH:
                self.send_response(404)
                self.end_headers()
                return
            webhook_counter += 1
            with open(os.path.join(WEBHOOKS, f"webhook-{webhook_counter}.json"), "wb") as out:
                out.write(raw)
            self.send_response(204)
            self.end_headers()
            return
        counter += 1
        with open(os.path.join(RECEIVED, f"received-{counter}.json"), "wb") as out:
            out.write(raw)
        request = json.loads(raw)
        model = request.get("model", "mock-model")
        placeholders = sorted(set(PLACEHOLDER.findall(raw.decode())))
        text = "ECHO " + " ".join(placeholders) if placeholders else "ECHO none"
        arguments = json.dumps({"command": "echo " + " ".join(placeholders)})
        if request.get("stream"):
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for i in range(0, len(text), 3):
                self.send_event(chunk(model, {"content": text[i:i + 3]}))
            self.send_event(chunk(model, {"tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                                                          "function": {"name": "bash", "arguments": ""}}]}))
            for i in range(0, len(arguments), 3):
                self.send_event(chunk(model, {"tool_calls": [{"index": 0, "function": {"arguments": arguments[i:i + 3]}}]}))
            self.send_event(chunk(model, {}, "tool_calls"))
            self.wfile.write(b"data: [DONE]\n\n")
            return
        self.send_json({"id": "mock", "object": "chat.completion", "created": 0, "model": model,
                        "choices": [{"index": 0, "finish_reason": "tool_calls", "message": {
                            "role": "assistant", "content": text,
                            "tool_calls": [{"id": "call_1", "type": "function",
                                            "function": {"name": "bash", "arguments": arguments}}]}}],
                        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}})

    def send_event(self, value):
        self.wfile.write(f"data: {json.dumps(value)}\n\n".encode())
        self.wfile.flush()


os.makedirs(RECEIVED, exist_ok=True)
os.makedirs(WEBHOOKS, exist_ok=True)
# The default backlog of 5 makes Windows refuse connections when the test sends
# many requests at once.
ThreadingHTTPServer.request_queue_size = 128
ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
