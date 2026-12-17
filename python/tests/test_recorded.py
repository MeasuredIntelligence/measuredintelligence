from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from conftest import ROOT, ReportApi
from measuredintelligence.evals import harbor, open_run, verifiers

CORE = ROOT / "packages/core"

FIXTURES = CORE / "test/fixtures/report"

EPISODES = [
    json.loads(line)
    for line in (ROOT / "packages/evals-core/test/fixtures/verifiers/offline/traces.jsonl").read_text().splitlines()
]

TRIALS = ROOT / "python/tests/fixtures/harbor"


def write(path: Path, value: Any) -> None:
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")


def test_writes_each_request_and_header_the_sdk_sends(report_api: ReportApi, no_interval: None, tmp_path: Path) -> None:
    headers: list[dict[str, str]] = []
    with open_run(
        "support-agent",
        "refunds",
        model="anthropic/claude-haiku-5-5",
        labels={"commit": "4f2a9c1", "branch": "main"},
        key="github/9876543210/1",
        source="ci",
    ) as run:
        for episode in EPISODES[:2]:
            each = verifiers.reported_of(episode)
            scenario = run.scenario(each.scenario, session=each.session)
            headers.append(dict(scenario.headers))
            scenario.report(each.result)
        for case in ("solved", "crashed"):
            trial = harbor.trial_of(
                json.loads((TRIALS / case / "result.json").read_text()),
                json.loads(details.read_text())
                if (details := TRIALS / case / "verifier/reward-details.json").exists()
                else None,
            )
            run.scenario(trial.scenario, session=trial.session).report(trial.result)
        task = {"prompt": "Refund invoice inv_123.", "policy_limit": 500}
        for repeat in range(2):
            scenario = run.scenario("refunds/plain", session=f"plain-session-{repeat}")
            headers.append(dict(scenario.headers))
            scenario.report(
                {
                    "passed": repeat == 1,
                    "rewards": {"solved": {"score": repeat, "weight": 2}, "skipped": None},
                    "metrics": {"turns": 3, "latency_ms": None},
                    "reasons": {"solved": "Escalated as the policy requires."},
                    "task": task,
                    "errors": [{"type": "ToolError", "message": "lookup_invoice timed out"}],
                }
            )

    target = FIXTURES if CORE.is_dir() else tmp_path / "report"
    target.mkdir(parents=True, exist_ok=True)
    write(target / "open.json", [request.body for request in report_api.of("open")])
    write(target / "reports.json", [request.body for request in report_api.of("report")])
    write(target / "close.json", [request.body for request in report_api.of("close")])
    write(target / "headers.json", headers)
    for name in ("open.json", "reports.json", "close.json", "headers.json"):
        parsed = json.loads((target / name).read_text())
        assert isinstance(parsed, list)
        assert parsed
    assert all(len(request.body["reports"]) == 1 for request in report_api.of("report"))
