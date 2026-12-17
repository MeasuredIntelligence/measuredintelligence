"""Reports a verifiers eval to Measured Intelligence: `measured-verifiers <workload>/<taskset> <vf-eval arguments>`
opens the run, sets `MEASURED_EVAL_HEADER` to its header, runs `vf-eval` in this process with the arguments given,
reports each episode as it finishes, and closes the run.

The eval's agent seat names the header in its client, so verifiers sends it on each of the seat's model calls, with the
rollout's trace id as `X-Session-ID`:

```toml
[env.agent.client]
type = "eval"
base_url = "https://api.measured.dev/v1"   # the Gateway
api_key_var = "MEASURED_API_KEY"
headers_from_env = { x-measured-eval = "MEASURED_EVAL_HEADER" }
```

The trace of the seat whose client names it is reported, as one run of the episode's scenario: its session is the
trace's id, its rewards, metrics, judge calls and errors the trace's, and its task the episode's. A trace of another
seat (a simulated user, a judge) isn't, and an episode in which more than one seat's client names it isn't either: name
it in the agent seat's client only. verifiers has no callback for a finished episode, so the launcher wraps the
function `vf-eval` writes each one to `traces.jsonl` with (`verifiers.v1.cli.eval.runner.append_episode`, at the
commit `reference/verifiers` pins), and fails an eval it saw fewer episodes of than `vf-eval` wrote."""

from __future__ import annotations

import os
import sys
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .errors import ReportError
from .run import EVAL_HEADER, Result, Run, open_run

HEADER_VARIABLE = "MEASURED_EVAL_HEADER"

LEGACY_EVAL_HEADER = "x-ambral-eval"

LEGACY_HEADER_VARIABLE = "AMBRAL_EVAL_HEADER"

USAGE = "usage: measured-verifiers <workload>/<taskset> [vf-eval arguments...]"


@dataclass(frozen=True)
class Reported:
    scenario: str
    session: str
    result: Result


def scenario_of(task: Mapping[str, Any]) -> str | None:
    for key in ("id", "name"):
        if isinstance(task.get(key), str) and task[key] != "":
            return str(task[key])
    index = task.get("idx")
    return str(index) if isinstance(index, int) else None


def _sends_header(trace: Mapping[str, Any]) -> bool:
    client = ((trace.get("agent") or {}).get("config") or {}).get("client") or {}
    named = client.get("headers_from_env") or {}
    return any(
        (name.lower() == EVAL_HEADER and variable == HEADER_VARIABLE)
        or (name.lower() == LEGACY_EVAL_HEADER and variable == LEGACY_HEADER_VARIABLE)
        for name, variable in named.items()
    )


def _result_of(trace: Mapping[str, Any], task: Mapping[str, Any]) -> Result:
    result: Result = {"rewards": trace.get("rewards") or {}, "task": task}
    if trace.get("metrics"):
        result["metrics"] = trace["metrics"]
    judge_calls = (trace.get("info") or {}).get("judge_calls")
    if judge_calls:
        result["judge_calls"] = judge_calls
    if trace.get("errors"):
        result["errors"] = trace["errors"]
    return result


def _seat(trace: Mapping[str, Any]) -> str:
    return str((trace.get("agent") or {}).get("name") or trace.get("id"))


def reported_of(episode: Mapping[str, Any]) -> Reported:
    task = (episode.get("task") or {}).get("data") or {}
    scenario = scenario_of(task)
    if scenario is None:
        raise ReportError(f"Episode {episode.get('id')}'s task has no id, name or index: give each task an `id`.")
    headed = [trace for trace in episode.get("traces") or [] if _sends_header(trace)]
    if not headed:
        raise ReportError(
            f"No trace of episode {episode.get('id')} (scenario {scenario}) was of a seat whose client sends "
            f'{EVAL_HEADER}: add `headers_from_env = {{ {EVAL_HEADER} = "{HEADER_VARIABLE}" }}` to the agent seat\'s '
            "client."
        )
    if len(headed) > 1:
        seats = ", ".join(_seat(trace) for trace in headed)
        raise ReportError(
            f"Episode {episode.get('id')} (scenario {scenario}) has {len(headed)} seats whose client sends "
            f"{EVAL_HEADER} ({seats}): name it in the agent seat's own client (`[env.agent.client]`) only, not in the "
            "eval's client, which every seat without a client of its own takes."
        )
    [trace] = headed
    return Reported(scenario=scenario, session=str(trace["id"]), result=_result_of(trace, {**task, "id": scenario}))


def _no_result(run: Run, why: str) -> None:
    print(f"Measured Intelligence: {why}", file=sys.stderr, flush=True)
    run.no_result(why)


def report_episode(run: Run, episode: Mapping[str, Any]) -> None:
    try:
        reported = reported_of(episode)
        scenario = run.scenario(reported.scenario, session=reported.session)
    except ReportError as error:
        _no_result(run, str(error))
        return
    except Exception as defect:
        _no_result(run, f"Episode {episode.get('id')} couldn't be reported: {defect!r}")
        return
    try:
        scenario.send(reported.result)
    except ReportError as error:
        print(f"Measured Intelligence: {error}", file=sys.stderr, flush=True)
    except Exception as defect:
        scenario.drop()
        _no_result(run, f"Scenario {reported.scenario} couldn't be reported: {defect!r}")


TRACES_FILE = "traces.jsonl"


@dataclass
class _Seen:
    episodes: int = 0
    traces: Path | None = None
    before: int = 0


def _lines(path: Path) -> int:
    try:
        with path.open("rb") as file:
            return sum(1 for line in file if line.strip())
    except OSError:
        return 0


def unseen(seen: _Seen) -> str | None:
    if seen.episodes == 0:
        return (
            "vf-eval finished without handing measured-verifiers an episode: it ran none, or this verifiers writes "
            "them other than through `verifiers.v1.cli.eval.runner.append_episode`. Install the verifiers "
            "`reference/verifiers` pins, or report with `open_run`."
        )
    written = 0 if seen.traces is None else _lines(seen.traces) - seen.before
    if written > seen.episodes:
        return (
            f"vf-eval wrote {written} episodes to {seen.traces}, and measured-verifiers was handed {seen.episodes}: "
            "this verifiers writes some other than through `verifiers.v1.cli.eval.runner.append_episode`. Install the "
            "verifiers `reference/verifiers` pins, or report with `open_run`."
        )
    return None


@contextmanager
def _reporting(runner: Any, run: Run) -> Iterator[_Seen]:
    original: Callable[..., Awaitable[None]] | None = getattr(runner, "append_episode", None)
    if original is None:
        raise ReportError(
            "This verifiers has no `verifiers.v1.cli.eval.runner.append_episode`, which measured-verifiers reports "
            "each episode from: install the verifiers `reference/verifiers` pins, or report with `open_run`."
        )
    wrapped = original
    seen = _Seen()

    async def append_episode(out: Any, episode: Any, lock: Any) -> None:
        if seen.traces is None:
            seen.traces = Path(out) / TRACES_FILE
            seen.before = _lines(seen.traces)
        await wrapped(out, episode, lock)
        seen.episodes += 1
        try:
            dumped = episode.model_dump(mode="json", exclude_none=True)
        except Exception as defect:
            _no_result(run, f"An episode couldn't be read: {defect!r}")
            return
        report_episode(run, dumped)

    runner.append_episode = append_episode
    try:
        yield seen
    finally:
        runner.append_episode = original


def _runs_nothing(args: Sequence[str]) -> bool:
    for arg in args:
        flag, _, value = arg.partition("=")
        if flag in ("-h", "--help") or (flag in ("--dry-run", "--dry_run") and value.lower() not in ("false", "0")):
            return True
    return not args


def main(argv: Sequence[str] | None = None) -> None:
    args = list(sys.argv[1:] if argv is None else argv)
    address = args[0] if args else ""
    workload, _, taskset = address.partition("/")
    if address.startswith("-") or not workload or not taskset:
        raise SystemExit(USAGE)

    try:
        from verifiers.v1.cli.eval import main as eval_main
        from verifiers.v1.cli.eval import runner
    except ImportError:
        raise SystemExit("measured-verifiers runs vf-eval: install verifiers in this environment.") from None

    if _runs_nothing(args[1:]):
        eval_main.main(args[1:])
        return
    try:
        run = open_run(workload, taskset)
    except ReportError as error:
        raise SystemExit(f"Measured Intelligence: {error}") from None
    os.environ[HEADER_VARIABLE] = run.header
    os.environ[LEGACY_HEADER_VARIABLE] = run.header
    exit_code: object = 0
    try:
        with _reporting(runner, run) as seen:
            eval_main.main(args[1:])
        missed = unseen(seen)
        if missed is not None:
            print(f"Measured Intelligence: {missed}", file=sys.stderr, flush=True)
            exit_code = 1
    except SystemExit as stop:
        exit_code = stop.code
    finally:
        try:
            run.close()
        except ReportError as error:
            print(f"Measured Intelligence: {error}", file=sys.stderr, flush=True)
            exit_code = exit_code or 1
    if exit_code:
        raise SystemExit(exit_code)
