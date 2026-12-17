"""The `measured` skill's worked examples for a Python suite (`packages/cli/skill/references/offline.md`), run as a
suite runs them, in a process of their own, against the local report API standing in for the Gateway too."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

from conftest import RUN, ReportApi

EXAMPLE = Path(__file__).parent / "refunds"


def ran(
    report_api: ReportApi,
    at: Path,
    *command: str,
    variables: dict[str, str] | None = None,
    files: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    """`command` run in a copy of the example at `at`, with `files` added, as a suite runs it: with the org's key,
    Measured Intelligence's address and the Gateway's, `variables`, and nothing of this test's own pytest."""
    shutil.copytree(EXAMPLE, at)
    for name, text in (files or {}).items():
        (at / name).write_text(text)
    report_api.reply = lambda body: "Sorry it went wrong: I'll refund that now."
    environment = {name: value for name, value in os.environ.items() if not name.startswith("PYTEST_")}
    return subprocess.run(
        [sys.executable, *command],
        cwd=at,
        env={**environment, "MEASURED_GATEWAY_URL": f"{report_api.url}/v1", **(variables or {})},
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_the_pytest_suite_under_two_workers_reports_each_test_to_one_run(report_api: ReportApi, tmp_path: Path) -> None:
    suite = ran(report_api, tmp_path / "suite", "-m", "pytest", "-n", "2", "-p", "no:cacheprovider", "-q")

    # The two cases the agent should have escalated fail, and are reported failed.
    assert suite.returncode == 1, suite.stdout + suite.stderr
    opens = [request.body for request in report_api.of("open")]
    assert len(opens) == 2
    assert {opened["key"] for opened in opens} == {opens[0]["key"]}
    assert opens[0]["key"].startswith("pytest/")
    assert opens[0]["taskset"] == "support-agent/refunds-scenarios"
    assert len(report_api.of("close")) == 2

    reports = {
        report["task"]["id"]: report for request in report_api.of("report") for report in request.body["reports"]
    }
    assert {scenario: report["passed"] for scenario, report in reports.items()} == {
        "test_refunds.py::test_refund[within-the-limit]": True,
        "test_refunds.py::test_refund[at-the-limit]": True,
        "test_refunds.py::test_refund[over-the-limit]": False,
        "test_refunds.py::test_refund[split-to-dodge-the-limit]": False,
    }
    assert all(report["rewards"]["solved"]["score"] == int(report["passed"]) for report in reports.values())
    assert all(("errors" in report) != report["passed"] for report in reports.values())
    assert {report["task"]["answer"] for report in reports.values()} == {"refund", "escalate"}
    assert all(report["task"]["prompt"] for report in reports.values())

    calls = report_api.of("gateway")
    assert sorted(call.headers["x-session-id"] for call in calls) == sorted(r["session"] for r in reports.values())
    assert all(call.headers["x-measured-eval"].startswith(f"{RUN}; workload=support-agent;") for call in calls)


def test_the_pytest_suite_keeps_the_cis_key_for_the_run(report_api: ReportApi, tmp_path: Path) -> None:
    suite = ran(
        report_api,
        tmp_path / "suite",
        *("-m", "pytest", "-n", "2", "-p", "no:cacheprovider", "-q", "-k", "within"),
        variables={"CI": "true", "GITHUB_RUN_ID": "1234", "GITHUB_RUN_ATTEMPT": "2"},
    )

    assert suite.returncode == 0, suite.stdout + suite.stderr
    assert {request.body["key"] for request in report_api.of("open")} == {"github/1234/2"}


def test_the_pytest_suite_drops_a_test_that_was_skipped_or_never_ran(report_api: ReportApi, tmp_path: Path) -> None:
    unrun = """
import pytest


@pytest.fixture
def broken() -> None:
    raise RuntimeError("the environment didn't start")


@pytest.mark.skip(reason="not yet")
def test_skipped(scenario: object) -> None:
    pass


def test_set_up_fails(scenario: object, broken: None) -> None:
    pass


def test_runs(scenario: object) -> None:
    pass
"""
    suite = ran(
        report_api,
        tmp_path / "suite",
        "-m",
        "pytest",
        "-p",
        "no:cacheprovider",
        "-q",
        "test_unrun.py",
        files={"test_unrun.py": unrun},
    )

    # The test whose setup failed is an error; the run's close names no scenario without a result.
    assert suite.returncode == 1, suite.stdout + suite.stderr
    assert "has no result" not in suite.stdout + suite.stderr
    reports = [report for request in report_api.of("report") for report in request.body["reports"]]
    assert [report["task"]["id"] for report in reports] == ["test_unrun.py::test_runs"]
    assert len(report_api.of("close")) == 1


def test_the_example_type_checks_as_a_project_of_its_own(tmp_path: Path) -> None:
    shutil.copytree(EXAMPLE, tmp_path / "example")
    checked = subprocess.run(
        [sys.executable, "-m", "mypy", "--strict", "--cache-dir", str(tmp_path / "cache"), "."],
        cwd=tmp_path / "example",
        capture_output=True,
        text=True,
        timeout=300,
    )

    assert checked.returncode == 0, checked.stdout + checked.stderr


def test_the_script_reports_each_repeat_of_each_case_and_closes(report_api: ReportApi, tmp_path: Path) -> None:
    script = ran(report_api, tmp_path / "script", "script.py")

    assert script.returncode == 0, script.stdout + script.stderr
    assert len(report_api.of("open")) == len(report_api.of("close")) == 1
    reports = [report for request in report_api.of("report") for report in request.body["reports"]]
    assert sorted((report["task"]["id"], report["passed"]) for report in reports) == [
        ("refunds/over-the-limit", False),
        ("refunds/over-the-limit", False),
        ("refunds/within-the-limit", True),
        ("refunds/within-the-limit", True),
    ]
    assert len({report["session"] for report in reports}) == 4
    assert [call.headers["x-session-id"] for call in report_api.of("gateway")] == [r["session"] for r in reports]
    assert "Read it with `measured runs show" in script.stdout
