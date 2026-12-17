"""Reports a Harbor job to Measured Intelligence: a job plugin that opens the run when the job starts, reports each
trial as it ends, and closes the run when the job ends, and `headers(trial)`, the headers the customer's agent class
sends on each of its model calls.

```sh
harbor run --plugin measuredintelligence.evals.harbor:Report \\
  --plugin-kwarg workload=support-agent --plugin-kwarg taskset=terminal-tasks ...
```

```python
from measuredintelligence.evals.harbor import headers

class SupportAgent(BaseAgent):
    async def run(self, instruction, environment, context):
        client = AsyncOpenAI(base_url=gateway_url, default_headers=headers(self.context_id))
        ...
```

A trial's scenario is its task's name, and its session the trial's id, which Harbor gives the agent as its
`context_id` and keeps apart for each attempt. Its rewards are the verifier's, and the reason for each is what its
criteria said of it, from the trial's `verifier/reward-details.json` when the verifier wrote one (rewardkit does). The
run's key is the job's id, which a resumed job keeps, so it reopens its run and reports the trials it runs now."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

from .errors import ReportError
from .run import EVAL_HEADER, SESSION_HEADER, Error, Result, Run, open_run
from .verifiers import HEADER_VARIABLE, LEGACY_HEADER_VARIABLE

MAX_REASON = 16_384


def _units(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def cut(reason: str) -> str:
    if _units(reason) <= MAX_REASON:
        return reason
    kept: list[str] = []
    units = 0
    for character in reason:
        units += _units(character)
        if units > MAX_REASON - 1:
            break
        kept.append(character)
    return "".join(kept) + "…"


@dataclass(frozen=True)
class Trial:
    scenario: str
    session: str
    result: Result


def key_of(job: UUID | str, variables: Mapping[str, str], given: str | None = None) -> str:
    return given or variables.get("MEASURED_EVAL_KEY") or variables.get("AMBRAL_EVAL_KEY") or str(job)


def _said(detail: Mapping[str, Any], prefix: str) -> list[str]:
    lines = [
        f"{prefix}{criterion.get('name')}: {criterion['reasoning']}"
        for criterion in detail.get("criteria") or []
        if isinstance(criterion, Mapping) and isinstance(criterion.get("reasoning"), str) and criterion["reasoning"]
    ]
    for component in detail.get("components") or []:
        if isinstance(component, Mapping) and isinstance(component.get("detail"), Mapping):
            lines += _said(component["detail"], f"{prefix}{component.get('name')}/")
    return lines


def reasons_of(details: Mapping[str, Any]) -> dict[str, str]:
    reasons: dict[str, str] = {}
    for name, detail in details.items():
        lines = _said(detail, "") if isinstance(detail, Mapping) else []
        if lines:
            reasons[name] = cut("\n".join(lines))
    return reasons


def trial_of(result: Mapping[str, Any], details: Mapping[str, Any] | None) -> Trial:
    rewards = (result.get("verifier_result") or {}).get("rewards") or {}
    exceptions = [result.get("exception_info")] + [
        step.get("exception_info") for step in result.get("step_results") or [] if isinstance(step, Mapping)
    ]
    errors: list[Error] = [
        {"type": info["exception_type"], "message": info["exception_message"]}
        for info in exceptions
        if isinstance(info, Mapping)
    ]
    task = {"id": result["task_name"], "name": result["task_name"]}
    if isinstance(result.get("task_checksum"), str):
        task["task_checksum"] = result["task_checksum"]
    reported: Result = {"rewards": {name: {"score": score} for name, score in rewards.items()}, "task": task}
    reasons = {name: reason for name, reason in reasons_of(details or {}).items() if name in rewards}
    if reasons:
        reported["reasons"] = reasons
    if errors:
        reported["errors"] = errors
    return Trial(scenario=result["task_name"], session=str(result["id"]), result=reported)


def headers(trial: UUID | str) -> dict[str, str]:
    """The headers each model call of a trial's agent carries: the run's, and the trial's id as its session. An agent
    class passes its `context_id`, the trial's id. Raises `ReportError` when the job runs without the plugin."""
    header = os.environ.get(HEADER_VARIABLE) or os.environ.get(LEGACY_HEADER_VARIABLE)
    if not header:
        raise ReportError(
            "No Measured Intelligence run is open: run the job with `--plugin "
            "measuredintelligence.evals.harbor:Report`, which opens one."
        )
    return {EVAL_HEADER: header, SESSION_HEADER: str(trial)}


def _details(trial_dir: Path) -> Mapping[str, Any] | None:
    path = trial_dir / "verifier" / "reward-details.json"
    try:
        details = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    return details if isinstance(details, Mapping) else None


class Report:
    """Harbor's job plugin (`--plugin measuredintelligence.evals.harbor:Report`): its `--plugin-kwarg`s name the
    `workload` and the suite's `taskset`, and may name the run's `model` (else `MEASURED_EVAL_MODEL`), `key` (else
    `MEASURED_EVAL_KEY`, else the job's id) and `source`."""

    def __init__(
        self,
        workload: str | None = None,
        taskset: str | None = None,
        model: str | None = None,
        key: str | None = None,
        source: str | None = None,
    ) -> None:
        if not workload or not taskset:
            raise ReportError("Name the suite: `--plugin-kwarg workload=<workload> --plugin-kwarg taskset=<taskset>`.")
        # Harbor's `parse_kwargs` reads a `--plugin-kwarg`'s value as JSON when it can: `key=1234` is a number.
        # https://github.com/harbor-framework/harbor/blob/500af91/src/harbor/cli/utils.py
        self._workload = str(workload)
        self._taskset = str(taskset)
        self._model = None if model is None else str(model)
        self._key = None if key is None else str(key)
        self._source = None if source is None else str(source)
        self._run: Run | None = None

    async def on_job_start(self, job: Any) -> None:
        """Opens the run, keyed by the job's id, before any trial runs: a run that can't be opened stops the job."""
        key = key_of(job.id, os.environ, self._key)
        self._run = await asyncio.to_thread(
            open_run, self._workload, self._taskset, model=self._model, key=key, source=self._source
        )
        os.environ[HEADER_VARIABLE] = self._run.header
        job.on_trial_ended(self._trial_ended)

    async def _trial_ended(self, event: Any) -> None:
        run = self._run
        if run is None:
            return
        try:
            trial = trial_of(
                event.result.model_dump(mode="json"), _details(Path(event.config.trials_dir) / event.config.trial_name)
            )
            scenario = run.scenario(trial.scenario, session=trial.session)
        except Exception as defect:
            why = str(defect) if isinstance(defect, ReportError) else f"A trial couldn't be reported: {defect!r}"
            print(f"Measured Intelligence: {why}", file=sys.stderr, flush=True)
            run.no_result(why)
            return
        try:
            scenario.send(trial.result)
        except ReportError as error:
            print(f"Measured Intelligence: {error}", file=sys.stderr, flush=True)
        except Exception as defect:
            scenario.drop()
            why = f"Scenario {trial.scenario} couldn't be reported: {defect!r}"
            print(f"Measured Intelligence: {why}", file=sys.stderr, flush=True)
            run.no_result(why)

    async def on_job_end(self, job_result: Any) -> None:
        """Closes the run once its reports are sent. Harbor logs a plugin's failure here and goes on, so it is printed
        too."""
        run = self._run
        if run is None:
            return
        try:
            await asyncio.to_thread(run.close)
        except ReportError as error:
            print(f"Measured Intelligence: {error}", file=sys.stderr, flush=True)
            raise
