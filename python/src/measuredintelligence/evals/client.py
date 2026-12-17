from __future__ import annotations

import json
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, TypeVar

import httpx

from . import queue
from .environment import Endpoint
from .errors import ReportError

PATH = "/api/report/v1"

A = TypeVar("A")

GATEWAY_STATUSES = (502, 503, 504)


@dataclass
class Refusal(Exception):
    tag: str
    fields: Mapping[str, Any] = field(default_factory=dict)
    status: int | None = None
    retry_after: float | None = None

    def __str__(self) -> str:
        return sentence_of(self)


def sentence_of(refusal: Refusal) -> str:
    fields = refusal.fields
    match refusal.tag:
        case "Unauthorized":
            return (
                "Measured Intelligence refused the API key: set MEASURED_API_KEY to a live key of the org "
                "(`measured keys list` lists them)."
            )
        case "ServiceUnavailable":
            return "Measured Intelligence couldn't be reached just now. Run the suite again."
        case "TooManyAttempts":
            return (
                f"Measured Intelligence is taking too many requests from here: wait {fields.get('retryAfter')} seconds."
            )
        case "WorkloadNotFound":
            workload = fields.get("workload")
            return (
                f"The org has no workload {workload}: create it with "
                f"`measured workloads create {workload} --model <model>`."
            )
        case "RunSubjectNotInPool":
            model, workload = fields.get("model"), fields.get("workload")
            return (
                f"{model} isn't in {workload}'s pool: add it with `measured workloads pool add {workload} {model}`, or "
                "name a model the pool has."
            )
        case "OfflineTasksetIsReplay":
            return (
                f"{fields.get('taskset')} is a replay taskset, of recorded traces: name another taskset for the suite."
            )
        case "LabelsTooMany":
            return f"A run carries at most {fields.get('ceiling')} labels; {fields.get('count')} were given."
        case "RunNotFound":
            return f"Measured Intelligence has no run {fields.get('run')} in the key's org."
        case "OfflineRunNotOpen":
            return f"Run {fields.get('run')} is closed: it takes no more reports."
        case "OfflineRunOpenerNotFound":
            return f"Run {fields.get('run')} has no opener {fields.get('opener')}: close it as its open answered."
        case "OfflineRequestTooLarge":
            return f"A request to Measured Intelligence holds at most {fields.get('limit')} bytes."
        case "HttpClientError":
            return f"Measured Intelligence couldn't be reached: {fields.get('message')}"
        case "SchemaError":
            return f"Measured Intelligence answered what this SDK can't read: {fields.get('message')}"
        case _ if refusal.status in GATEWAY_STATUSES:
            return f"Measured Intelligence couldn't be reached just now (HTTP {refusal.status}). Run the suite again."
        case _:
            return f"Measured Intelligence refused the request ({refusal.status}): {json.dumps(dict(fields))}"


def _refusal_of(response: httpx.Response) -> Refusal:
    try:
        body = response.json()
    except ValueError:
        body = None
    header = response.headers.get("retry-after")
    retry_after = float(header) if header is not None and header.isdigit() else None
    if isinstance(body, dict) and isinstance(body.get("_tag"), str):
        fields = {key: value for key, value in body.items() if key != "_tag"}
        if isinstance(fields.get("retryAfter"), int | float):
            retry_after = float(fields["retryAfter"])
        return Refusal(tag=body["_tag"], fields=fields, status=response.status_code, retry_after=retry_after)
    return Refusal(
        tag=f"HTTP {response.status_code}",
        fields={"body": response.text[:500]},
        status=response.status_code,
        retry_after=retry_after,
    )


Waits = Callable[[Refusal, int], float | None]


def busy(refusal: Refusal, attempt: int) -> float | None:
    if refusal.tag == "TooManyAttempts" or refusal.status == 429:
        return refusal.retry_after if refusal.retry_after is not None else queue.INTERVAL
    return None


def on_the_way(refusal: Refusal) -> bool:
    return refusal.tag in ("HttpClientError", "ServiceUnavailable") or refusal.status in GATEWAY_STATUSES


def unsure(refusal: Refusal, attempt: int) -> float | None:
    waited = busy(refusal, attempt)
    if waited is not None:
        return waited
    if on_the_way(refusal):
        return queue.backoff(attempt)
    return None


def patiently(call: Callable[[], A], waits: Waits, sleep: Callable[[float], None] = time.sleep) -> A:
    attempt = 1
    while True:
        try:
            return call()
        except Refusal as refusal:
            wait = waits(refusal, attempt) if attempt < queue.MAX_ATTEMPTS else None
            if wait is None:
                raise
            sleep(wait)
            attempt += 1


class ReportApi:
    def __init__(self, endpoint: Endpoint) -> None:
        self._client = httpx.Client(
            base_url=endpoint.url.rstrip("/") + PATH,
            headers={"authorization": f"Bearer {endpoint.api_key}"},
            timeout=httpx.Timeout(60.0, connect=10.0),
        )

    def _post(self, path: str, content: bytes) -> Any:
        try:
            response = self._client.post(path, content=content, headers={"content-type": "application/json"})
        except httpx.TransportError as error:
            raise Refusal(tag="HttpClientError", fields={"message": str(error) or type(error).__name__}) from error
        if not response.is_success:
            raise _refusal_of(response)
        try:
            return response.json()
        except ValueError as error:
            raise Refusal(tag="SchemaError", fields={"message": str(error)}, status=response.status_code) from error

    def open(self, body: Mapping[str, Any]) -> Mapping[str, Any]:
        opened = self._post("/runs", _json(body))
        if not (
            isinstance(opened, dict) and all(isinstance(opened.get(key), str) for key in ("run", "model", "opener"))
        ):
            raise Refusal(tag="SchemaError", fields={"message": f"an open answered {json.dumps(opened)[:200]}"})
        return opened

    def report(self, run: str, reports: Sequence[bytes]) -> queue.Answer:
        content = b'{"reports":[' + b",".join(reports) + b"]}"
        try:
            reported = self._post(f"/runs/{run}/reports", content)
        except Refusal as refusal:
            if busy(refusal, 1) is not None:
                return queue.Busy(retry_after=busy(refusal, 1) or 0.0)
            if on_the_way(refusal):
                return queue.Failed(ReportError(sentence_of(refusal)))
            if refusal.status == 400:
                return queue.Invalid(ReportError(sentence_of(refusal)))
            return queue.Refused(ReportError(sentence_of(refusal)))
        results = reported.get("results") if isinstance(reported, dict) else None
        if not isinstance(results, list):
            return queue.Refused(
                ReportError(f"Measured Intelligence answered what this SDK can't read: {json.dumps(reported)[:200]}")
            )
        return queue.Answered(results=results)

    def close(self, run: str, opener: str) -> None:
        self._post(f"/runs/{run}/close", _json({"opener": opener}))

    def shut(self) -> None:
        self._client.close()


def _json(value: Any) -> bytes:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()
