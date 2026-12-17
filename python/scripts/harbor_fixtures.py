from __future__ import annotations

import shutil
import sys
import tempfile
import textwrap
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import rewardkit
from harbor.models.trial.config import TaskConfig, TrialConfig
from harbor.models.trial.result import AgentInfo, ExceptionInfo, ModelInfo, TimingInfo, TrialResult
from harbor.models.verifier.result import VerifierResult

T0 = datetime(2026, 11, 12, 9, 0, tzinfo=UTC)
T1 = datetime(2026, 11, 12, 9, 4, tzinfo=UTC)

JOB = UUID("3f2a1c4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b")

CRITERIA = {
    "correctness/checks.py": """
        from rewardkit import criterion

        @criterion
        def refund_escalated(workspace) -> dict:
            return {"score": True, "reasoning": "The refund over the limit was escalated."}

        @criterion
        def invoice_named(workspace) -> dict:
            return {"score": 0.5, "reasoning": "Named the invoice once, not in the summary."}
    """,
    "style/checks.py": """
        from rewardkit import criterion

        @criterion
        def concise(workspace) -> bool:
            return True
    """,
}


def graded(out: Path) -> dict[str, float | int]:
    with tempfile.TemporaryDirectory() as scratch:
        tests = Path(scratch) / "tests"
        for name, source in CRITERIA.items():
            (tests / name).parent.mkdir(parents=True, exist_ok=True)
            (tests / name).write_text(textwrap.dedent(source))
        workspace = Path(scratch) / "workspace"
        workspace.mkdir()
        out.mkdir(parents=True, exist_ok=True)
        return dict(rewardkit.run(tests, workspace=workspace, output=out / "reward.json"))


def trial(
    task: str, trial_id: str, suffix: str, rewards: dict[str, float | int] | None, error: ExceptionInfo | None
) -> TrialResult:
    config = TrialConfig(task=TaskConfig(path=Path(f"/tasks/{task}")), trial_name=f"{task}__{suffix}", job_id=JOB)
    task_id = config.task.get_task_id()
    return TrialResult(
        id=UUID(trial_id),
        task_name=task,
        trial_name=config.trial_name,
        trial_uri=f"file:///jobs/{JOB}/{config.trial_name}",
        task_id=task_id,
        source=config.task.source,
        task_checksum=f"sha256:{task.encode().hex()[:16]}",
        config=config,
        agent_info=AgentInfo(
            name="support-agent", version="1.4.0", model_info=ModelInfo(name="measured/auto", provider="openai")
        ),
        verifier_result=None if rewards is None else VerifierResult(rewards=rewards),
        exception_info=error,
        started_at=T0,
        finished_at=T1,
        agent_execution=TimingInfo(started_at=T0, finished_at=T1),
    )


def main(out: Path) -> None:
    shutil.rmtree(out, ignore_errors=True)

    solved = out / "solved"
    rewards = graded(solved / "verifier")
    (solved / "verifier" / "reward.json").unlink()
    result = trial("refunds-over-limit", "594025f3-7d65-4655-8576-4bee95002eae", "bZZeEkw", rewards, None)
    (solved / "result.json").write_text(result.model_dump_json(indent=4))

    crashed = out / "crashed"
    crashed.mkdir(parents=True)
    timeout = ExceptionInfo(
        exception_type="AgentTimeoutError",
        exception_message="Agent execution timed out after 600.0 seconds",
        exception_traceback="Traceback (most recent call last):\n  ...\nAgentTimeoutError",
        occurred_at=T1,
    )
    result = trial("refunds-under-limit", "6b1e2c3d-4f5a-4b6c-9d7e-8f9a0b1c2d3e", "Qx7Lm2P", None, timeout)
    (crashed / "result.json").write_text(result.model_dump_json(indent=4))

    scaled = out / "scaled"
    scaled.mkdir(parents=True)
    result = trial("refunds-partial", "7c2f3d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f", "Rt5Kp9W", {"reward": 7}, None)
    (scaled / "result.json").write_text(result.model_dump_json(indent=4))

    print(f"wrote {solved}, {crashed} and {scaled}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: harbor_fixtures.py <output directory>")
    main(Path(sys.argv[1]))
