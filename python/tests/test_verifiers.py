from __future__ import annotations

import asyncio
import json
import os
import sys
import types
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest

from conftest import ROOT, RUN, ReportApi
from measuredintelligence.evals import ReportError, open_run, verifiers

EPISODES: list[dict[str, Any]] = [
    json.loads(line)
    for line in (ROOT / "packages/evals-core/test/fixtures/verifiers/offline/traces.jsonl").read_text().splitlines()
]

SOLVED, NAMED, SCALED = EPISODES


def test_reports_the_trace_of_the_seat_that_sends_the_header_with_its_scores_and_the_episodes_task() -> None:
    reported = verifiers.reported_of(SOLVED)
    agent = SOLVED["traces"][1]

    assert reported.scenario == "refunds/over-the-limit"
    assert reported.session == agent["id"]
    assert reported.result == {
        "rewards": {"solved": {"score": 1.0, "weight": 1.0}, "polite": {"score": 0.5, "weight": 0.5}},
        "metrics": {"turns": 1.0, "refund_usd": 650.0, "unscored": None},
        "judge_calls": agent["info"]["judge_calls"],
        "errors": [{"type": "ToolError", "message": "lookup_invoice timed out once"}],
        "task": SOLVED["task"]["data"],
    }


def test_names_a_task_with_no_id_by_its_name_then_its_index() -> None:
    named = verifiers.reported_of(NAMED)
    scaled = verifiers.reported_of(SCALED)

    assert named.scenario == named.result["task"]["id"] == "refunds/under-the-limit"
    assert named.result["rewards"] == {"solved": {"score": 0.0, "weight": 1.0}, "polite": None}
    assert scaled.scenario == "2"


def test_refuses_an_episode_none_of_whose_seats_sends_the_header_naming_what_to_add() -> None:
    unheaded = {**SOLVED, "traces": SOLVED["traces"][:1]}
    with pytest.raises(ReportError, match=r'headers_from_env = \{ x-measured-eval = "MEASURED_EVAL_HEADER" \}'):
        verifiers.reported_of(unheaded)


class Episode:
    def __init__(self, record: Mapping[str, Any]) -> None:
        self._record = record

    def model_dump(self, *, mode: str, exclude_none: bool) -> Mapping[str, Any]:
        assert (mode, exclude_none) == ("json", True)
        return self._record


def stand_in_vf_eval(
    monkeypatch: pytest.MonkeyPatch,
    episodes: list[dict[str, Any]],
    exit_code: int = 0,
    out: Path | None = None,
    unhooked: int = 0,
) -> list[Any]:
    written: list[Any] = []
    runner = types.ModuleType("verifiers.v1.cli.eval.runner")

    def line(path: Path) -> None:
        with (path / "traces.jsonl").open("a") as file:
            file.write("{}\n")

    async def append_episode(out: Any, episode: Any, lock: Any) -> None:
        written.append((out, episode._record, dict(os.environ)))
        if isinstance(out, Path):
            line(out)

    monkeypatch.setattr(runner, "append_episode", append_episode, raising=False)
    main = types.ModuleType("verifiers.v1.cli.eval.main")

    def run_main(argv: list[str]) -> None:
        written.append(argv)

        async def complete() -> None:
            for episode in episodes:
                await runner.append_episode(out or "outputs/run", Episode(episode), asyncio.Lock())

        asyncio.run(complete())
        for _ in range(unhooked):
            assert out is not None
            line(out)
        if exit_code:
            raise SystemExit(exit_code)

    monkeypatch.setattr(main, "main", run_main, raising=False)
    package = types.ModuleType("verifiers.v1.cli.eval")
    monkeypatch.setattr(package, "main", main, raising=False)
    monkeypatch.setattr(package, "runner", runner, raising=False)
    for name, module in {
        "verifiers": types.ModuleType("verifiers"),
        "verifiers.v1": types.ModuleType("verifiers.v1"),
        "verifiers.v1.cli": types.ModuleType("verifiers.v1.cli"),
        "verifiers.v1.cli.eval": package,
        "verifiers.v1.cli.eval.main": main,
        "verifiers.v1.cli.eval.runner": runner,
    }.items():
        monkeypatch.setitem(sys.modules, name, module)
    return written


def test_launches_vf_eval_with_the_runs_header_reports_each_episode_and_closes(
    report_api: ReportApi, monkeypatch: pytest.MonkeyPatch, no_interval: None
) -> None:
    written = stand_in_vf_eval(monkeypatch, [SOLVED, NAMED])

    verifiers.main(["support-agent/refunds", "@", "eval.toml"])

    argv, (_, _, variables), _ = written
    assert argv == ["@", "eval.toml"]
    assert variables["MEASURED_EVAL_HEADER"] == f"{RUN}; workload=support-agent; model=dummy/primary"
    assert [request.body["taskset"] for request in report_api.of("open")] == ["support-agent/refunds"]
    sessions = [report["session"] for request in report_api.of("report") for report in request.body["reports"]]
    assert sessions == [SOLVED["traces"][1]["id"], NAMED["traces"][0]["id"]]
    assert len(report_api.of("close")) == 1


def test_closes_naming_an_episode_it_couldnt_report_and_exits_with_vf_evals_code_or_1(
    report_api: ReportApi, monkeypatch: pytest.MonkeyPatch, no_interval: None, capsys: pytest.CaptureFixture[str]
) -> None:
    stand_in_vf_eval(monkeypatch, [SCALED])
    with pytest.raises(SystemExit) as exited:
        verifiers.main(["support-agent/refunds", "@", "eval.toml"])
    assert exited.value.code == 1
    assert "reward `quality` is 7.0, outside the scale" in capsys.readouterr().err

    stand_in_vf_eval(monkeypatch, [], exit_code=130)
    with pytest.raises(SystemExit) as interrupted:
        verifiers.main(["support-agent/refunds", "@", "eval.toml"])
    assert interrupted.value.code == 130
    assert len(report_api.of("close")) == 2


def test_asks_for_the_suite_before_opening_anything(report_api: ReportApi) -> None:
    with pytest.raises(SystemExit, match="usage: measured-verifiers <workload>/<taskset>"):
        verifiers.main(["@", "eval.toml"])
    assert report_api.requests == []


def test_refuses_an_episode_in_which_more_than_one_seat_sends_the_header_naming_the_seats() -> None:
    user, agent = SOLVED["traces"]
    both = {**SOLVED, "traces": [{**user, "agent": {**user["agent"], "config": agent["agent"]["config"]}}, agent]}
    with pytest.raises(ReportError, match=r"has 2 seats whose client sends x-measured-eval \(user, agent\)"):
        verifiers.reported_of(both)


def test_counts_an_episode_it_fails_to_read_as_a_scenario_with_no_result_and_goes_on(
    report_api: ReportApi, no_interval: None, capsys: pytest.CaptureFixture[str]
) -> None:
    run = open_run("support-agent", "refunds")
    verifiers.report_episode(run, {**SOLVED, "traces": ["not a trace"]})
    verifiers.report_episode(run, SOLVED)

    with pytest.raises(ReportError, match=r"no result for 1 of the scenarios") as closed:
        run.close()
    assert "AttributeError" in str(closed.value)
    assert "AttributeError" in capsys.readouterr().err
    assert len(report_api.of("report")) == 1


def test_fails_an_eval_it_was_handed_no_episode_of_or_fewer_than_vf_eval_wrote(
    report_api: ReportApi,
    monkeypatch: pytest.MonkeyPatch,
    no_interval: None,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    stand_in_vf_eval(monkeypatch, [])
    with pytest.raises(SystemExit) as exited:
        verifiers.main(["support-agent/refunds", "@", "eval.toml"])
    assert exited.value.code == 1
    assert "finished without handing measured-verifiers an episode" in capsys.readouterr().err

    (tmp_path / "traces.jsonl").write_text("{}\n")
    stand_in_vf_eval(monkeypatch, [SOLVED], out=tmp_path, unhooked=1)
    with pytest.raises(SystemExit) as fewer:
        verifiers.main(["support-agent/refunds", "@", "eval.toml"])
    assert fewer.value.code == 1
    assert "vf-eval wrote 2 episodes to" in capsys.readouterr().err

    stand_in_vf_eval(monkeypatch, [NAMED], out=tmp_path)
    verifiers.main(["support-agent/refunds", "@", "eval.toml"])


@pytest.mark.parametrize("arguments", [[], ["--help"], ["@", "eval.toml", "--dry-run"]])
def test_opens_no_run_when_vf_eval_runs_nothing(
    report_api: ReportApi, monkeypatch: pytest.MonkeyPatch, arguments: list[str]
) -> None:
    written = stand_in_vf_eval(monkeypatch, [])
    verifiers.main(["support-agent/refunds", *arguments])

    assert written == [arguments]
    assert report_api.requests == []
