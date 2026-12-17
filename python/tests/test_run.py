from __future__ import annotations

import asyncio
import math
import threading
import time
from typing import Any

import pytest

from conftest import OPENER, RUN, Answer, ReportApi
from measuredintelligence.evals import ReportError, open_run

SOLVED: Any = {"rewards": {"solved": {"score": 1}}}


def test_opens_the_run_of_the_environments_model_key_and_source_and_hands_out_headers(
    report_api: ReportApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("MEASURED_EVAL_MODEL", "dummy/env-model")
    monkeypatch.setenv("MEASURED_EVAL_KEY", "dummy-env-key")
    monkeypatch.setenv("CI", "true")

    with open_run("support-agent", "refunds", labels={"branch": "main"}) as run:
        scenario = run.scenario("refunds/over-the-limit", session="agent-session-1")
        scenario.send(SOLVED)

    [opened] = report_api.of("open")
    assert opened.headers["authorization"] == "Bearer dummy-api-key"
    assert opened.body == {
        "taskset": "support-agent/refunds",
        "key": "dummy-env-key",
        "model": "dummy/env-model",
        "labels": {"branch": "main"},
        "source": "ci",
    }
    assert (run.id, run.model) == (RUN, "dummy/env-model")
    assert scenario.headers == {
        "x-measured-eval": f"{RUN}; workload=support-agent; model=dummy/env-model",
        "x-session-id": "agent-session-1",
    }
    assert [request.body for request in report_api.of("close")] == [{"opener": OPENER}]


def test_mints_a_key_per_open_and_reads_local_without_a_ci(report_api: ReportApi) -> None:
    for _ in range(2):
        open_run("support-agent", "refunds").close()

    first, second = (request.body for request in report_api.of("open"))
    assert first["source"] == second["source"] == "local"
    assert first["key"] != second["key"]
    assert "model" not in first


def test_sends_reports_in_batches_of_at_most_100_each_in_the_order_queued(report_api: ReportApi) -> None:
    with open_run("support-agent", "refunds") as run:
        stored = [run.scenario(f"refunds/{n}").send(SOLVED) for n in range(250)]

    assert all(future.done() and future.exception() is None for future in stored)
    batches = [request.body["reports"] for request in report_api.of("report")]
    assert all(1 <= len(batch) <= 100 for batch in batches)
    assert [report["task"]["id"] for batch in batches for report in batch] == [f"refunds/{n}" for n in range(250)]


def test_sends_the_first_report_at_once_then_waits_out_the_second(report_api: ReportApi) -> None:
    run = open_run("support-agent", "refunds")
    started = time.monotonic()
    run.scenario("refunds/first").report(SOLVED)
    first = time.monotonic()
    run.scenario("refunds/second").report(SOLVED)
    second = time.monotonic()
    run.close()

    assert first - started < 0.9
    assert second - started >= 1.0
    assert len(report_api.of("report")) == 2


def test_waits_a_429s_retry_after_then_sends_the_same_reports_again(report_api: ReportApi) -> None:
    report_api.script(
        "report", Answer(429, {"_tag": "TooManyAttempts", "message": "Too many", "retryAfter": 1}, {"retry-after": "1"})
    )
    with open_run("support-agent", "refunds") as run:
        started = time.monotonic()
        run.scenario("refunds/busy").report(SOLVED)
        waited = time.monotonic() - started

    refused, sent = report_api.of("report")
    assert refused.body == sent.body
    assert waited >= 1.0


def test_waits_out_a_429_on_open_and_refuses_anything_else_with_what_to_do(report_api: ReportApi) -> None:
    report_api.script(
        "open",
        Answer(429, {"_tag": "TooManyAttempts", "message": "Too many", "retryAfter": 0}),
        Answer(404, {"_tag": "WorkloadNotFound", "workload": "support-agent"}),
    )
    with pytest.raises(ReportError, match=r"create it with `measured workloads create support-agent --model <model>`"):
        open_run("support-agent", "refunds")
    assert len(report_api.of("open")) == 2

    report_api.script("open", Answer(409, {"_tag": "RunSubjectNotInPool", "workload": "support-agent", "model": "m"}))
    with pytest.raises(ReportError, match=r"add it with `measured workloads pool add support-agent m`"):
        open_run("support-agent", "refunds", model="m")


def test_refuses_to_open_without_a_key_before_sending_anything(
    report_api: ReportApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("MEASURED_API_KEY")
    with pytest.raises(ReportError, match="Set MEASURED_API_KEY"):
        open_run("support-agent", "refunds")
    assert report_api.requests == []


def test_refuses_a_reward_off_the_scale_before_queueing_it_and_closes_naming_it(
    report_api: ReportApi, no_interval: None
) -> None:
    run = open_run("support-agent", "refunds")
    with pytest.raises(ReportError, match=r"reward `quality` is 7, outside the scale of 0 \(fails\) to 1"):
        run.scenario("refunds/scaled").send({"rewards": {"quality": {"score": 7}}})
    run.scenario("refunds/fine").report(SOLVED)

    with pytest.raises(ReportError, match=r"no result for 1 of the scenarios") as closed:
        run.close()
    assert "refunds/scaled" in str(closed.value)
    assert [report["task"]["id"] for request in report_api.of("report") for report in request.body["reports"]] == [
        "refunds/fine"
    ]


def test_closes_naming_a_scenario_never_reported_and_one_ambral_refused_with_why(
    report_api: ReportApi, no_interval: None, capsys: pytest.CaptureFixture[str]
) -> None:
    report_api.script(
        "report",
        Answer(
            200,
            {"results": [{"session": "refused-session", "code": "session_taken", "message": "Session taken."}]},
        ),
    )
    run = open_run("support-agent", "refunds")
    run.scenario("refunds/forgotten")
    refused = run.scenario("refunds/refused", session="refused-session").send(SOLVED)
    with pytest.raises(ReportError, match="Session taken"):
        refused.result()
    run.scenario("refunds/stored").report(SOLVED)

    with pytest.raises(ReportError) as closed:
        run.close()
    assert str(closed.value) == (
        "Measured Intelligence has no result for 2 of the scenarios this process ran:\n"
        "- Scenario refunds/forgotten was never reported.\n"
        "- Scenario refunds/refused: Session taken."
    )
    assert capsys.readouterr().out == (
        f"Measured Intelligence: closed run {RUN}, with 1 result from here. Read it with `measured runs show {RUN}`.\n"
    )
    assert len(report_api.of("close")) == 1


def test_closes_once_however_often_close_is_called_and_refuses_a_report_after(report_api: ReportApi) -> None:
    run = open_run("support-agent", "refunds")
    late = run.scenario("refunds/late")
    for _ in range(2):
        with pytest.raises(ReportError, match="Scenario refunds/late was never reported"):
            run.close()

    assert len(report_api.of("close")) == 1
    with pytest.raises(ReportError, match="after its run's close"):
        late.send(SOLVED)


def test_sends_a_close_again_after_ambral_couldnt_take_it_just_now(report_api: ReportApi, no_interval: None) -> None:
    report_api.script("close", Answer(503, {"_tag": "ServiceUnavailable"}))
    open_run("support-agent", "refunds").close()

    assert [request.body for request in report_api.of("close")] == [{"opener": OPENER}, {"opener": OPENER}]


def test_sends_a_scenarios_task_once_then_its_id_alone_while_it_is_the_same(
    report_api: ReportApi, no_interval: None
) -> None:
    task = {"prompt": "Refund invoice inv_123.", "policy_limit": 500}
    with open_run("support-agent", "refunds") as run:
        for sent in (task, task, {**task, "policy_limit": 600}):
            run.scenario("refunds/a").report({"rewards": {"solved": {"score": 1}}, "task": sent})

    tasks = [request.body["reports"][0]["task"] for request in report_api.of("report")]
    assert tasks == [
        {**task, "id": "refunds/a"},
        {"id": "refunds/a"},
        {**task, "policy_limit": 600, "id": "refunds/a"},
    ]


def test_refuses_a_session_that_isnt_a_session_id_before_anything_is_sent(report_api: ReportApi) -> None:
    with open_run("support-agent", "refunds") as run, pytest.raises(ReportError, match="isn't a session id"):
        run.scenario("refunds/a", session="no spaces")
    assert report_api.of("report") == []


def test_gives_reports_up_with_the_refusal_when_the_run_isnt_open(report_api: ReportApi, no_interval: None) -> None:
    report_api.script("report", Answer(409, {"_tag": "OfflineRunNotOpen", "run": RUN}))
    run = open_run("support-agent", "refunds")
    with pytest.raises(ReportError, match=f"Run {RUN} is closed: it takes no more reports."):
        run.scenario("refunds/a").report(SOLVED)
    with pytest.raises(ReportError, match="no result for 1"):
        run.close()


def test_ends_its_sending_thread_once_closed(report_api: ReportApi, no_interval: None) -> None:
    for n in range(3):
        with open_run("support-agent", "refunds") as run:
            run.scenario(f"refunds/{n}").report(SOLVED)

    senders = [thread for thread in threading.enumerate() if thread.name == "ambral-reports"]
    for thread in senders:
        thread.join(timeout=5)
    assert not any(thread.is_alive() for thread in senders)


def test_stores_a_report_whose_asyncio_wait_timed_out_and_still_closes(report_api: ReportApi) -> None:
    report_api.script("report", Answer(429, {"_tag": "TooManyAttempts", "message": "Too many", "retryAfter": 1}))
    run = open_run("support-agent", "refunds")
    scenario = run.scenario("refunds/slow")

    async def wait_briefly() -> None:
        await asyncio.wait_for(asyncio.wrap_future(scenario.send(SOLVED)), 0.1)

    with pytest.raises(asyncio.TimeoutError):
        asyncio.run(wait_briefly())
    closing = threading.Thread(target=run.close)
    closing.start()
    closing.join(timeout=10)

    assert not closing.is_alive()
    assert len(report_api.of("report")) == 2
    assert len(report_api.of("close")) == 1


def test_refuses_a_report_that_isnt_json_before_queueing_it(report_api: ReportApi, no_interval: None) -> None:
    run = open_run("support-agent", "refunds")
    with pytest.raises(ReportError, match=r"refunds/nan's report doesn't go as JSON"):
        run.scenario("refunds/nan").send({"rewards": {"solved": {"score": 1}}, "task": {"threshold": math.nan}})
    with pytest.raises(ReportError, match="no result for 1"):
        run.close()
    assert report_api.of("report") == []


def test_sends_again_one_by_one_the_reports_of_a_request_refused_whole_so_only_the_bad_one_is_lost(
    report_api: ReportApi,
) -> None:
    def stored(session: str) -> Answer:
        return Answer(200, {"results": [{"session": session, "trace": "tr_0000000000000000", "repeat": 0}]})

    report_api.script(
        "report",
        Answer(429, {"_tag": "TooManyAttempts", "message": "Too many", "retryAfter": 1}),
        Answer(400, {"_tag": "HttpApiDecodeError", "message": "reports[1].task.prompt: Expected an array"}),
        stored("session-good"),
        Answer(400, {"_tag": "HttpApiDecodeError", "message": "reports[0].task.prompt: Expected an array"}),
        stored("session-fine"),
    )
    run = open_run("support-agent", "refunds")
    for name in ("good", "bad", "fine"):
        run.scenario(f"refunds/{name}", session=f"session-{name}").send(SOLVED)
    with pytest.raises(ReportError, match=r"no result for 1 of the scenarios") as closed:
        run.close()

    sizes = [len(request.body["reports"]) for request in report_api.of("report")]
    assert sizes[1:] == [3, 1, 1, 1]
    assert "Expected an array" in str(closed.value)


def test_sends_a_report_and_a_close_again_after_an_edges_502_503_or_504(
    report_api: ReportApi, no_interval: None
) -> None:
    report_api.script("report", Answer(504, "<html>Gateway Timeout</html>"))
    report_api.script("close", Answer(502, "<html>Bad Gateway</html>"), Answer(503, "<html>Unavailable</html>"))
    with open_run("support-agent", "refunds") as run:
        run.scenario("refunds/a").report(SOLVED)

    assert len(report_api.of("report")) == 2
    assert len(report_api.of("close")) == 3


def test_counts_each_scenario_with_no_result_naming_a_reason_they_share_once(report_api: ReportApi) -> None:
    run = open_run("support-agent", "refunds")
    run.no_result("Episode e1 had no trace of the agent's seat.")
    run.no_result("Episode e1 had no trace of the agent's seat.")
    run.no_result("Episode e2 had no task.")

    with pytest.raises(ReportError) as closed:
        run.close()
    assert str(closed.value) == (
        "Measured Intelligence has no result for 3 of the scenarios this process ran:\n"
        "- Episode e1 had no trace of the agent's seat.\n"
        "- Episode e2 had no task."
    )


def test_asks_no_result_of_a_scenario_dropped(report_api: ReportApi) -> None:
    with open_run("support-agent", "refunds") as run:
        run.scenario("refunds/skipped").drop()
    assert report_api.of("report") == []
