from __future__ import annotations

import threading
from collections.abc import Callable, Sequence
from concurrent.futures import Future
from typing import Any

import pytest

from measuredintelligence.evals import ReportError, queue
from measuredintelligence.evals.queue import Answer, Answered, Idle, Invalid, Send, Wait, Waiting, plan, request_bytes


def waiting(
    sizes: list[int] | None = None,
    sent_at: float | None = None,
    until: float | None = None,
    closing: bool = False,
    alone: int = 0,
) -> Waiting:
    return Waiting(sizes=[100] if sizes is None else sizes, sent_at=sent_at, until=until, closing=closing, alone=alone)


def test_does_nothing_while_nothing_is_queued_and_sends_at_once_when_nothing_went_in_the_last_second() -> None:
    assert plan(waiting(sizes=[]), 5.0) == Idle()
    assert plan(waiting(sizes=[100, 200]), 5.0) == Send(count=2)
    assert plan(waiting(sent_at=3.0), 5.0) == Send(count=1)


def test_waits_out_the_second_after_a_request_unless_a_full_request_waits_or_the_run_is_closing() -> None:
    assert plan(waiting(sent_at=4.5), 5.0) == Wait(until=5.5)
    assert plan(waiting(sent_at=4.5, closing=True), 5.0) == Send(count=1)
    full = [100] * queue.MAX_REPORTS
    assert plan(waiting(sizes=full, sent_at=4.5), 5.0) == Send(count=100)
    assert plan(waiting(sizes=[*full, 100], sent_at=4.5), 5.0) == Send(count=100)


def test_sends_no_more_of_the_queue_than_a_requests_bytes_hold() -> None:
    half = queue.MAX_REQUEST_BYTES // 2
    assert plan(waiting(sizes=[half, half, half], sent_at=4.5), 5.0) == Send(count=1)
    assert request_bytes([half]) <= queue.MAX_REQUEST_BYTES < request_bytes([half, half])


def test_waits_until_the_report_apis_ask_even_when_closing() -> None:
    assert plan(waiting(until=9.0, closing=True), 5.0) == Wait(until=9.0)
    assert plan(waiting(until=9.0), 9.0) == Send(count=1)


def test_backs_off_1_2_4_8_seconds() -> None:
    assert [queue.backoff(attempt) for attempt in range(1, queue.MAX_ATTEMPTS)] == [1.0, 2.0, 4.0, 8.0]


def test_sends_a_report_that_goes_alone_at_once_by_itself() -> None:
    assert plan(waiting(sizes=[100, 100, 100], sent_at=4.5, alone=2), 5.0) == Send(count=1)
    assert plan(waiting(sizes=[100, 100], until=9.0, alone=2), 5.0) == Wait(until=9.0)


def offered(answers: Callable[[Sequence[bytes]], Answer], *bodies: bytes) -> list[Future[None]]:
    sending = queue.Queue(answers)
    futures = [sending.offer(f"refunds/{index}", body) for index, body in enumerate(bodies)]
    sending.drain()
    return futures


def test_sends_again_one_a_request_the_reports_of_a_request_refused_whole_for_its_content(
    no_interval: None,
) -> None:
    sent: list[list[bytes]] = []

    def answers(reports: Sequence[bytes]) -> Answer:
        sent.append(list(reports))
        if len(reports) > 1 or reports == [b"bad"]:
            return Invalid(ReportError("Measured Intelligence refused the request (400)."))
        return Answered(results=[{"session": "s"}])

    sending = queue.Queue(answers)
    with sending._changed:
        futures = [sending.offer(f"refunds/{index}", body) for index, body in enumerate((b"good", b"bad", b"fine"))]
    sending.drain()

    assert sent == [[b"good", b"bad", b"fine"], [b"good"], [b"bad"], [b"fine"]]
    assert [future.exception() is None for future in futures] == [True, False, True]


def test_gives_a_report_up_when_ambral_answers_a_result_it_cant_read(no_interval: None) -> None:
    unreadable: Any = ["stored"]
    [future] = offered(lambda reports: Answered(results=unreadable), b"{}")
    assert "no result this SDK can read" in str(future.exception())


def test_gives_every_report_it_holds_up_when_its_thread_fails_and_refuses_more(no_interval: None) -> None:
    broken = threading.Event()

    def clock() -> float:
        if broken.is_set():
            raise RuntimeError("the clock broke")
        return 0.0

    sending = queue.Queue(lambda reports: Answered(results=[{"session": "s"}] * len(reports)), clock)
    with sending._changed:
        broken.set()
        future = sending.offer("refunds/a", b"{}")
    sending.drain()

    assert "the clock broke" in str(future.exception())
    with pytest.raises(ReportError, match="the clock broke"):
        sending.offer("refunds/b", b"{}")


def test_resolves_an_offers_future_that_a_caller_cancelled(no_interval: None) -> None:
    [future] = offered(lambda reports: Answered(results=[{"session": "s"}]), b"{}")
    assert not future.cancel()
    assert future.exception() is None
