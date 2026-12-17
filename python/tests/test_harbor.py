from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest

from conftest import ROOT, RUN, ReportApi
from measuredintelligence.evals import ReportError, harbor

TRIALS = ROOT / "python/tests/fixtures/harbor"


def result(case: str) -> dict[str, Any]:
    return dict(json.loads((TRIALS / case / "result.json").read_text()))


def details(case: str) -> dict[str, Any] | None:
    path = TRIALS / case / "verifier/reward-details.json"
    return dict(json.loads(path.read_text())) if path.exists() else None


def test_reports_a_trial_by_its_task_and_id_with_the_verifiers_rewards_and_its_criterias_reasons() -> None:
    trial = harbor.trial_of(result("solved"), details("solved"))

    assert trial.scenario == "refunds-over-limit"
    assert trial.session == "594025f3-7d65-4655-8576-4bee95002eae"
    assert trial.result == {
        "rewards": {"correctness": {"score": 0.75}, "style": {"score": 1.0}},
        "task": {"id": "refunds-over-limit", "name": "refunds-over-limit", "task_checksum": "sha256:726566756e64732d"},
        "reasons": {
            "correctness": "refund_escalated: The refund over the limit was escalated.\n"
            "invoice_named: Named the invoice once, not in the summary."
        },
    }


def test_reports_a_trial_that_crashed_with_its_exception_and_no_rewards() -> None:
    trial = harbor.trial_of(result("crashed"), None)

    assert trial.result["rewards"] == {}
    assert trial.result["errors"] == [
        {"type": "AgentTimeoutError", "message": "Agent execution timed out after 600.0 seconds"}
    ]


def test_reads_the_reasons_of_rewardkits_groups_by_their_components() -> None:
    group = {
        "kind": "group",
        "score": 0.5,
        "components": [
            {"name": "tone", "weight": 1.0, "detail": {"criteria": [{"name": "kind", "reasoning": "Kind."}]}}
        ],
    }
    assert harbor.reasons_of({"quality": group, "style": {"criteria": [{"name": "c", "value": 1}]}}) == {
        "quality": "tone/kind: Kind."
    }


def test_keys_a_jobs_run_by_the_jobs_id_which_a_resumed_job_keeps_unless_a_key_is_named() -> None:
    job = UUID("3f2a1c4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b")
    assert harbor.key_of(job, {}) == harbor.key_of(job, {}) == "3f2a1c4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b"
    assert harbor.key_of(job, {"MEASURED_EVAL_KEY": "nightly-1"}) == "nightly-1"
    assert harbor.key_of(job, {"MEASURED_EVAL_KEY": "nightly-1"}, "dummy-kwarg-key") == "dummy-kwarg-key"


class Job:
    def __init__(self, id: UUID) -> None:
        self.id = id
        self.ended: list[Any] = []

    def on_trial_ended(self, callback: Any) -> Job:
        self.ended.append(callback)
        return self


def ended(case: str, trials_dir: Path) -> SimpleNamespace:
    trial = result(case)
    return SimpleNamespace(
        result=SimpleNamespace(model_dump=lambda mode: trial),
        config=SimpleNamespace(trials_dir=trials_dir, trial_name=case),
    )


def test_opens_by_the_jobs_id_reports_each_trial_as_it_ends_and_closes_when_the_job_ends(
    report_api: ReportApi, no_interval: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = Job(UUID("3f2a1c4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b"))
    plugin = harbor.Report(workload="support-agent", taskset="terminal-tasks", model="dummy/candidate")

    async def run_job() -> dict[str, str]:
        await plugin.on_job_start(job)
        agent_headers = harbor.headers(UUID("594025f3-7d65-4655-8576-4bee95002eae"))
        for case in ("solved", "crashed"):
            for callback in job.ended:
                await callback(ended(case, TRIALS))
        await plugin.on_job_end(None)
        return agent_headers

    agent_headers = asyncio.run(run_job())

    [opened] = report_api.of("open")
    assert opened.body["key"] == "3f2a1c4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b"
    assert opened.body["model"] == "dummy/candidate"
    assert agent_headers == {
        "x-measured-eval": f"{RUN}; workload=support-agent; model=dummy/candidate",
        "x-session-id": "594025f3-7d65-4655-8576-4bee95002eae",
    }
    reports = [report for request in report_api.of("report") for report in request.body["reports"]]
    assert [(report["session"], report["task"]["id"]) for report in reports] == [
        ("594025f3-7d65-4655-8576-4bee95002eae", "refunds-over-limit"),
        ("6b1e2c3d-4f5a-4b6c-9d7e-8f9a0b1c2d3e", "refunds-under-limit"),
    ]
    assert "reasons" in reports[0]
    assert len(report_api.of("close")) == 1


def test_refuses_a_trial_whose_reward_is_off_the_scale_and_closes_naming_it(
    report_api: ReportApi, no_interval: None, capsys: pytest.CaptureFixture[str]
) -> None:
    job = Job(UUID("3f2a1c4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b"))
    plugin = harbor.Report(workload="support-agent", taskset="terminal-tasks")

    async def run_job() -> None:
        await plugin.on_job_start(job)
        await job.ended[0](ended("scaled", TRIALS))
        await plugin.on_job_end(None)

    with pytest.raises(ReportError, match="refunds-partial's reward `reward` is 7, outside the scale"):
        asyncio.run(run_job())
    assert report_api.of("report") == []
    assert "outside the scale" in capsys.readouterr().err


def test_stops_the_job_when_the_run_cant_be_opened_or_the_suite_isnt_named(
    report_api: ReportApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(ReportError, match="Name the suite"):
        harbor.Report(workload="support-agent")

    monkeypatch.delenv("MEASURED_API_KEY")
    job = Job(UUID("3f2a1c4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b"))
    with pytest.raises(ReportError, match="Set MEASURED_API_KEY"):
        asyncio.run(harbor.Report(workload="support-agent", taskset="terminal-tasks").on_job_start(job))
    assert job.ended == []


def test_refuses_an_agents_headers_when_no_run_is_open(report_api: ReportApi) -> None:
    with pytest.raises(ReportError, match=r"--plugin measuredintelligence\.evals\.harbor:Report"):
        harbor.headers(UUID("594025f3-7d65-4655-8576-4bee95002eae"))


def test_cuts_a_reason_to_the_utf16_code_units_the_report_api_counts_never_within_a_character() -> None:
    fits = "a" * (harbor.MAX_REASON - 2) + "😀"
    assert harbor.cut(fits) == fits
    cut = harbor.cut("a" * (harbor.MAX_REASON - 2) + "😀b")
    assert cut == "a" * (harbor.MAX_REASON - 2) + "…"
    assert len(cut.encode("utf-16-le")) // 2 <= harbor.MAX_REASON
    assert len(harbor.cut("😀" * harbor.MAX_REASON).encode("utf-16-le")) // 2 == harbor.MAX_REASON - 1


def test_counts_a_trial_it_fails_to_read_as_a_scenario_with_no_result_and_goes_on(
    report_api: ReportApi, no_interval: None, capsys: pytest.CaptureFixture[str]
) -> None:
    job = Job(UUID("3f2a1c4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b"))
    plugin = harbor.Report(workload="support-agent", taskset="terminal-tasks")
    broken = SimpleNamespace(
        result=SimpleNamespace(model_dump=lambda mode: {"id": "no task name"}),
        config=SimpleNamespace(trials_dir=TRIALS, trial_name="broken"),
    )

    async def run_job() -> None:
        await plugin.on_job_start(job)
        await job.ended[0](broken)
        await job.ended[0](ended("solved", TRIALS))
        await plugin.on_job_end(None)

    with pytest.raises(ReportError, match=r"no result for 1 of the scenarios[\s\S]*KeyError"):
        asyncio.run(run_job())
    assert len(report_api.of("report")) == 1
    assert "KeyError" in capsys.readouterr().err
