from __future__ import annotations

import threading
import time
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import Future
from concurrent.futures import wait as wait_all
from dataclasses import dataclass, field
from typing import Any

from .errors import ReportError

INTERVAL = 1.0

MAX_ATTEMPTS = 5

MAX_REPORTS = 100

MAX_REQUEST_BYTES = 8 * 1024 * 1024


@dataclass(frozen=True)
class Waiting:
    sizes: Sequence[int]
    sent_at: float | None
    until: float | None
    closing: bool
    alone: int = 0


@dataclass(frozen=True)
class Idle:
    pass


@dataclass(frozen=True)
class Wait:
    until: float


@dataclass(frozen=True)
class Send:
    count: int


Plan = Idle | Wait | Send


def request_bytes(sizes: Sequence[int]) -> int:
    return len('{"reports":[]}') + sum(size + 1 for size in sizes)


def _fitting(sizes: Sequence[int]) -> int:
    count = 0
    while count < min(len(sizes), MAX_REPORTS) and request_bytes(sizes[: count + 1]) <= MAX_REQUEST_BYTES:
        count += 1
    return max(count, 1)


def plan(waiting: Waiting, now: float) -> Plan:
    if not waiting.sizes:
        return Idle()
    if waiting.until is not None and now < waiting.until:
        return Wait(until=waiting.until)
    if waiting.alone > 0:
        return Send(count=1)
    count = _fitting(waiting.sizes)
    full = count < len(waiting.sizes) or count == MAX_REPORTS
    if full or waiting.closing or waiting.sent_at is None or now >= waiting.sent_at + INTERVAL:
        return Send(count=count)
    return Wait(until=waiting.sent_at + INTERVAL)


def backoff(attempt: int) -> float:
    return INTERVAL * (1 << (attempt - 1))


@dataclass(frozen=True)
class Answered:
    results: Sequence[Mapping[str, Any]]


@dataclass(frozen=True)
class Busy:
    retry_after: float


@dataclass(frozen=True)
class Failed:
    error: ReportError


@dataclass(frozen=True)
class Refused:
    error: ReportError


@dataclass(frozen=True)
class Invalid:
    error: ReportError


Answer = Answered | Busy | Failed | Refused | Invalid


@dataclass(frozen=True)
class Entry:
    scenario: str
    body: bytes
    done: Future[None] = field(default_factory=Future)


def _settle(entry: Entry, error: ReportError | None) -> None:
    if entry.done.done():
        return
    if error is None:
        entry.done.set_result(None)
    else:
        entry.done.set_exception(error)


def _outcome(entry: Entry, result: object) -> ReportError | None:
    if not isinstance(result, Mapping):
        return ReportError(f"Ambral answered no result this SDK can read for scenario {entry.scenario}: {result!r}.")
    if "code" in result:
        return ReportError(f"Scenario {entry.scenario}: {result.get('message')}")
    return None


class Queue:
    def __init__(self, send: Callable[[Sequence[bytes]], Answer], clock: Callable[[], float] = time.monotonic) -> None:
        self._send = send
        self._clock = clock
        self._changed = threading.Condition()
        self._queued: list[Entry] = []
        self._sending: list[Entry] = []
        self._alone = 0
        self._sent_at: float | None = None
        self._until: float | None = None
        self._closing = False
        self._attempts = 0
        self._broken: ReportError | None = None
        threading.Thread(target=self._run, name="ambral-reports", daemon=True).start()

    def offer(self, scenario: str, body: bytes) -> Future[None]:
        if request_bytes([len(body)]) > MAX_REQUEST_BYTES:
            raise ReportError(
                f"Scenario {scenario}'s report is {len(body)} bytes as JSON, and a request to Ambral holds at most "
                f"{MAX_REQUEST_BYTES}: report less of its task or its judge calls."
            )
        entry = Entry(scenario=scenario, body=body)
        entry.done.set_running_or_notify_cancel()
        with self._changed:
            if self._broken is not None:
                raise self._broken
            if self._closing:
                raise ReportError(
                    f"Scenario {scenario} was reported after its run's close() began: report each scenario first."
                )
            self._queued.append(entry)
            self._changed.notify_all()
        return entry.done

    def drain(self) -> None:
        with self._changed:
            self._closing = True
            pending = [entry.done for entry in [*self._sending, *self._queued]]
            self._changed.notify_all()
        wait_all(pending)

    def _run(self) -> None:
        try:
            self._loop()
        except Exception as defect:
            self._abandon(ReportError(f"The SDK failed to send its reports: {defect!r}"))

    def _abandon(self, error: ReportError) -> None:
        with self._changed:
            self._broken = error
            held = [*self._sending, *self._queued]
            self._sending, self._queued = [], []
            self._changed.notify_all()
        for entry in held:
            _settle(entry, error)

    def _loop(self) -> None:
        while True:
            with self._changed:
                while True:
                    now = self._clock()
                    next_step = plan(
                        Waiting(
                            sizes=[len(entry.body) for entry in self._queued],
                            sent_at=self._sent_at,
                            until=self._until,
                            closing=self._closing,
                            alone=self._alone,
                        ),
                        now,
                    )
                    if isinstance(next_step, Send):
                        break
                    if isinstance(next_step, Idle) and self._closing and not self._sending:
                        return
                    self._changed.wait(None if isinstance(next_step, Idle) else next_step.until - now)
                batch = self._queued[: next_step.count]
                del self._queued[: next_step.count]
                alone = self._alone > 0
                self._alone -= 1 if alone else 0
                self._sending = batch
                self._sent_at = now
            self._act(batch, self._answer(batch), now, alone)

    def _answer(self, batch: Sequence[Entry]) -> Answer:
        try:
            return self._send([entry.body for entry in batch])
        except Exception as defect:
            return Refused(ReportError(f"The SDK failed to send: {defect!r}"))

    def _act(self, batch: Sequence[Entry], answer: Answer, at: float, alone: bool) -> None:
        with self._changed:
            self._sending = []
            if isinstance(answer, Busy):
                self._requeue(batch, at + answer.retry_after, 0, alone)
                return
            if isinstance(answer, Failed) and self._attempts + 1 < MAX_ATTEMPTS:
                self._requeue(batch, at + backoff(self._attempts + 1), self._attempts + 1, alone)
                return
            if isinstance(answer, Invalid) and len(batch) > 1:
                self._requeue(batch, None, 0, True)
                return
            self._until = None
            self._attempts = 0
            self._changed.notify_all()
        if isinstance(answer, Answered):
            for index, entry in enumerate(batch):
                if index < len(answer.results):
                    _settle(entry, _outcome(entry, answer.results[index]))
                else:
                    _settle(entry, ReportError(f"Ambral answered no result for scenario {entry.scenario}."))
        else:
            for entry in batch:
                _settle(entry, answer.error)

    def _requeue(self, batch: Sequence[Entry], until: float | None, attempts: int, alone: bool) -> None:
        self._queued[:0] = batch
        if alone:
            self._alone += len(batch)
        self._until = until
        self._attempts = attempts
        self._changed.notify_all()
