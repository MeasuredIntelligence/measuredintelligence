"""Reports each test that takes the `scenario` fixture to Measured Intelligence, as one run of a scenario whose id is
the test's."""

from __future__ import annotations

import os
import uuid
from collections.abc import Generator, Iterator, Mapping
from typing import Any

import pytest

from measuredintelligence.evals import Result, Reward, Run, Scenario, open_run

WORKLOAD = "support-agent"
TASKSET = "refunds-scenarios"

CI_RUN_IDS = ("GITHUB_RUN_ID", "CI_PIPELINE_ID", "CIRCLE_WORKFLOW_ID", "BUILDKITE_BUILD_ID")
"""The variables the SDK keys a run by on a CI, so every job of the CI's workflow run shares it."""

_CALLED = pytest.StashKey[pytest.TestReport]()


def pytest_configure(config: pytest.Config) -> None:
    # pytest-xdist's workers inherit the controller's environment, so with one key they open one run.
    keyed = any(os.environ.get(name) for name in ("MEASURED_EVAL_KEY", *CI_RUN_IDS))
    if not hasattr(config, "workerinput") and not keyed:
        os.environ["MEASURED_EVAL_KEY"] = f"pytest/{uuid.uuid4()}"


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item: pytest.Item) -> Generator[None, pytest.TestReport, pytest.TestReport]:
    report = yield
    if report.when == "call":
        item.stash[_CALLED] = report
    return report


@pytest.fixture(scope="session")
def measured_run() -> Iterator[Run]:
    with open_run(WORKLOAD, TASKSET) as run:
        yield run


class Case:
    """A test's run of its scenario: the headers its agent's model client sends, the scenario's task, and the scores
    the test gives."""

    def __init__(self, scenario: Scenario) -> None:
        self.scenario = scenario
        self.headers = dict(scenario.headers)
        self.task: Mapping[str, Any] | None = None
        """The scenario's task, as verifiers' `TaskData` holds one: its prompt, what it expects, any keys of yours."""
        self.rewards: dict[str, Reward] = {}
        self.reasons: dict[str, str] = {}

    def score(self, name: str, score: float, reason: str | None = None) -> None:
        """Scores the scenario on reward `name`, from 0 (fails) to 1 (passes), with why."""
        self.rewards[name] = {"score": score}
        if reason is not None:
            self.reasons[name] = reason


@pytest.fixture
def scenario(measured_run: Run, request: pytest.FixtureRequest) -> Iterator[Case]:
    case = Case(measured_run.scenario(request.node.nodeid))
    yield case
    called = request.node.stash.get(_CALLED, None)
    if called is None or called.skipped:
        case.scenario.drop()
        return
    result: Result = {"passed": called.passed, "rewards": case.rewards, "reasons": case.reasons}
    if case.task is not None:
        result["task"] = case.task
    if called.failed:
        result["errors"] = [{"type": "TestFailed", "message": called.longreprtext[-4000:]}]
    # Queued, not awaited: the run's close, when the session ends, fails naming any report Measured Intelligence
    # refused.
    case.scenario.send(result)
