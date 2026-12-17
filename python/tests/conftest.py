from __future__ import annotations

import json
import threading
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

collect_ignore = ["examples/refunds"]

ROOT = Path(__file__).resolve().parents[2]

RUN = "00000070-0000-4000-8000-000000000000"
OPENER = "00000071-0000-4000-8000-000000000000"
PRIMARY = "dummy/primary"
API_KEY = "dummy-api-key"


@dataclass(frozen=True)
class Request:
    path: str
    headers: dict[str, str]
    body: Any


@dataclass(frozen=True)
class Answer:
    status: int
    body: Any
    headers: dict[str, str] = field(default_factory=dict)


class ReportApi:
    def __init__(self, url: str) -> None:
        self.url = url
        self.requests: list[Request] = []
        self.reply: Callable[[Any], str] = lambda body: "dummy reply"
        self._scripted: dict[str, list[Answer]] = {"open": [], "report": [], "close": [], "gateway": []}
        self._lock = threading.Lock()

    def script(self, kind: str, *answers: Answer) -> None:
        with self._lock:
            self._scripted[kind].extend(answers)

    def of(self, kind: str) -> list[Request]:
        return [request for request in self.requests if _kind(request.path) == kind]

    def answer(self, request: Request) -> Answer:
        kind = _kind(request.path)
        with self._lock:
            self.requests.append(request)
            if self._scripted[kind]:
                return self._scripted[kind].pop(0)
        if request.headers.get("authorization") != f"Bearer {API_KEY}":
            return Answer(401, {"_tag": "Unauthorized"})
        if kind == "gateway":
            return Answer(200, {"choices": [{"message": {"role": "assistant", "content": self.reply(request.body)}}]})
        if kind == "open":
            return Answer(200, {"run": RUN, "model": request.body.get("model", PRIMARY), "opener": OPENER})
        if kind == "report":
            return Answer(
                200,
                {
                    "results": [
                        {"session": report["session"], "trace": f"tr_{index:016x}", "repeat": 0}
                        for index, report in enumerate(request.body["reports"])
                    ]
                },
            )
        return Answer(200, {})


def _kind(path: str) -> str:
    if path.startswith("/v1/"):
        return "gateway"
    if path.endswith("/reports"):
        return "report"
    if path.endswith("/close"):
        return "close"
    return "open"


@pytest.fixture
def report_api(monkeypatch: pytest.MonkeyPatch) -> Iterator[ReportApi]:
    api: ReportApi

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("content-length") or 0)
            body = json.loads(self.rfile.read(length) or b"null")
            headers = {name.lower(): value for name, value in self.headers.items()}
            answer = api.answer(Request(path=self.path, headers=headers, body=body))
            content = json.dumps(answer.body).encode()
            self.send_response(answer.status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(content)))
            for name, value in answer.headers.items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(content)

        def log_message(self, format: str, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    api = ReportApi(f"http://127.0.0.1:{server.server_address[1]}")
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    for name in (
        "CI",
        "GITHUB_RUN_ID",
        "GITHUB_RUN_ATTEMPT",
        "CI_PIPELINE_ID",
        "CIRCLE_WORKFLOW_ID",
        "BUILDKITE_BUILD_ID",
        "MEASURED_EVAL_KEY",
        "MEASURED_EVAL_MODEL",
        "MEASURED_EVAL_SOURCE",
        "MEASURED_EVAL_HEADER",
        "AMBRAL_API_KEY",
        "AMBRAL_URL",
        "AMBRAL_EVAL_KEY",
        "AMBRAL_EVAL_MODEL",
        "AMBRAL_EVAL_SOURCE",
        "AMBRAL_EVAL_HEADER",
    ):
        monkeypatch.setenv(name, "")
        monkeypatch.delenv(name)
    monkeypatch.setenv("MEASURED_API_KEY", API_KEY)
    monkeypatch.setenv("MEASURED_URL", api.url)
    try:
        yield api
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture
def no_interval(monkeypatch: pytest.MonkeyPatch) -> None:
    from measuredintelligence.evals import queue

    monkeypatch.setattr(queue, "INTERVAL", 0.0)
