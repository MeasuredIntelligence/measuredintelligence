from __future__ import annotations

import hashlib
import json
import math
import os
import re
import threading
import uuid
from collections.abc import Mapping, Sequence
from concurrent.futures import Future
from contextlib import AbstractContextManager
from dataclasses import dataclass, field
from types import TracebackType
from typing import Any, TypedDict

from . import _current, client, environment, queue
from .errors import ReportError

EVAL_HEADER = "x-measured-eval"

SESSION_HEADER = "x-session-id"

_SESSION = re.compile(r"[A-Za-z0-9_-]{8,128}")


class _Reward(TypedDict):
    score: float


class Reward(_Reward, total=False):
    """One reward: a score from 0 (fails) to 1 (passes), and its weight, 1 when absent, from 0 to 1000."""

    weight: float


class Error(TypedDict):
    type: str
    message: str


class Result(TypedDict, total=False):
    """What a suite reports of one run of a scenario. A suite that scores on another scale divides by it: a score out
    of 10 is reported as a tenth of it. What else it measures goes in `metrics`, which has no bound."""

    passed: bool
    """The suite's own verdict on the scenario."""
    rewards: Mapping[str, Reward | None]
    """Each reward by its name; `None` for one that didn't run."""
    metrics: Mapping[str, float | None]
    reasons: Mapping[str, str]
    """Why each score was given, by the name of its reward or metric."""
    task: Mapping[str, Any]
    """The scenario's task, as verifiers' `TaskData` holds one: its prompt, what it expects, and any keys of the
    suite's."""
    judge_calls: Sequence[Mapping[str, Any]]
    """Each judge exchange behind the scores, as verifiers records one."""
    errors: Sequence[Error]


def header_of(run: str, workload: str, model: str) -> str:
    return f"{run}; workload={workload}; model={model}"


def _finite(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


def _named(what: str, names: Mapping[str, Any]) -> None:
    for name in names:
        if not isinstance(name, str) or name == "":
            raise ReportError(f"{what} has a name that isn't a non-empty string: {name!r}.")


def _rewards(scenario: str, rewards: Mapping[str, Reward | None]) -> dict[str, Any]:
    _named(f"Scenario {scenario}'s rewards", rewards)
    checked: dict[str, Any] = {}
    for name, reward in rewards.items():
        if reward is None:
            checked[name] = None
            continue
        if not isinstance(reward, Mapping) or set(reward) - {"score", "weight"}:
            raise ReportError(
                f"Scenario {scenario}'s reward `{name}` is {reward!r}: a reward is "
                '{"score": <0 to 1>, "weight": <0 to 1000, optional>}.'
            )
        score = reward.get("score")
        if not _finite(score) or not 0 <= score <= 1:
            raise ReportError(
                f"Scenario {scenario}'s reward `{name}` is {score!r}, outside the scale of 0 (fails) to 1 (passes): "
                "divide it by its own scale, or report it as a metric, which has no bound."
            )
        if "weight" in reward and (not _finite(reward["weight"]) or not 0 <= reward["weight"] <= 1000):
            raise ReportError(
                f"Scenario {scenario}'s reward `{name}` has weight {reward['weight']!r}: a weight is from 0 to 1000."
            )
        checked[name] = dict(reward)
    return checked


def report_of(scenario: str, session: str, result: Result, *, task_sent: bool) -> dict[str, Any]:
    if not isinstance(scenario, str) or not 1 <= len(scenario) <= 512:
        raise ReportError(f"A scenario's id is 1 to 512 characters: {scenario!r} isn't.")
    rewards = _rewards(scenario, result.get("rewards") or {})
    report: dict[str, Any] = {
        "session": session,
        "task": {"id": scenario} if task_sent else {**(result.get("task") or {}), "id": scenario},
        "rewards": rewards,
    }
    if "passed" in result:
        if not isinstance(result["passed"], bool):
            raise ReportError(f"Scenario {scenario}'s `passed` is {result['passed']!r}, not True or False.")
        report["passed"] = result["passed"]
    if "metrics" in result:
        metrics = result["metrics"]
        _named(f"Scenario {scenario}'s metrics", metrics)
        for name, value in metrics.items():
            if value is not None and not _finite(value):
                raise ReportError(f"Scenario {scenario}'s metric `{name}` is {value!r}, not a finite number or None.")
        report["metrics"] = dict(metrics)
    if "reasons" in result:
        reasons = result["reasons"]
        _named(f"Scenario {scenario}'s reasons", reasons)
        for name, reason in reasons.items():
            if not isinstance(reason, str):
                raise ReportError(f"Scenario {scenario}'s reason for `{name}` is {reason!r}, not a string.")
        report["reasons"] = dict(reasons)
    if "judge_calls" in result:
        report["judgeCalls"] = [dict(call) for call in result["judge_calls"]]
    if "errors" in result:
        for error in result["errors"]:
            if not (isinstance(error.get("type"), str) and isinstance(error.get("message"), str)):
                raise ReportError(f"Scenario {scenario}'s error {error!r} has no `type` and `message`.")
        report["errors"] = [dict(error) for error in result["errors"]]
    return report


def _json(value: Any) -> bytes:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


def body_of(scenario: str, report: Mapping[str, Any]) -> bytes:
    try:
        return _json(report)
    except (TypeError, ValueError) as error:
        raise ReportError(
            f"Scenario {scenario}'s report doesn't go as JSON ({error}): its task, judge calls and errors hold only "
            "strings, finite numbers, booleans, None, lists and dicts."
        ) from None


def _digest(task: Mapping[str, Any]) -> str:
    return hashlib.sha256(json.dumps(task, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


@dataclass
class _Handed:
    scenario: str
    stored: Future[None] | None = None
    refused: str | None = None


class Scenario:
    """One run of a scenario: the headers its agent's model calls carry, and how its result is reported."""

    def __init__(self, reporting: _Reporting, id: str, session: str, headers: Mapping[str, str]) -> None:
        self._reporting = reporting
        self.id = id
        """The scenario's id in the suite, stable across runs."""
        self.session = session
        """The session its calls are recorded under: the agent's own, when it was given one, or one minted for it."""
        self.headers: Mapping[str, str] = headers
        """The headers every model call of the scenario's agent carries: the run's, and its session."""

    def current(self) -> AbstractContextManager[None]:
        """Makes this the current scenario within the block: each request a client of
        `measuredintelligence.evals.httpx`'s transports sends within it, in this thread or asyncio task or one started
        within it, carries its headers."""
        return _current.entered(self.headers)

    def send(self, result: Result) -> Future[None]:
        """Queues the scenario's result, and answers what resolves once Measured Intelligence stored it, or fails with
        why it didn't. Raises `ReportError` at once for a result that doesn't fit: a reward outside 0 to 1, a name that
        isn't a string. Whether it was stored is told by the run's `close()` too."""
        return self._reporting.send(self, result)

    def report(self, result: Result) -> None:
        """Reports the scenario's result, and returns once Measured Intelligence stored it. Reports are sent together,
        about once a second, so it may take that long. A task this process already sent unchanged for the scenario goes
        as its id alone, which takes the revision the run last stored for it."""
        self.send(result).result()

    def drop(self) -> None:
        """This run of the scenario has no result to report (it was skipped): the run's `close()` asks for none."""
        self._reporting.drop(self)


class _Reporting:
    def __init__(self, api: client.ReportApi, run: str, header: str) -> None:
        self._header = header
        self._queue = queue.Queue(lambda reports: api.report(run, reports))
        self._lock = threading.Lock()
        self._handed: dict[str, _Handed] = {}
        self._stored: dict[str, str] = {}

    def scenario(self, id: str, session: str | None) -> Scenario:
        if session is None:
            session = uuid.uuid4().hex
        elif not isinstance(session, str) or _SESSION.fullmatch(session) is None:
            raise ReportError(
                f"Scenario {id}'s session, {session!r}, isn't a session id: 8 to 128 letters, digits, `_` or `-`."
            )
        with self._lock:
            self._handed[session] = _Handed(scenario=id)
        return Scenario(self, id, session, {EVAL_HEADER: self._header, SESSION_HEADER: session})

    def send(self, scenario: Scenario, result: Result) -> Future[None]:
        task = {**(result.get("task") or {}), "id": scenario.id}
        digest = _digest(task)
        try:
            with self._lock:
                sent = self._stored.get(scenario.id) == digest
            report = report_of(scenario.id, scenario.session, result, task_sent=sent)
            stored = self._queue.offer(scenario.id, body_of(scenario.id, report))
        except ReportError as error:
            with self._lock:
                self._handed[scenario.session] = _Handed(scenario=scenario.id, refused=str(error))
            raise
        with self._lock:
            self._handed[scenario.session] = _Handed(scenario=scenario.id, stored=stored)

        def remember(done: Future[None]) -> None:
            if done.exception() is None:
                with self._lock:
                    self._stored[scenario.id] = digest

        stored.add_done_callback(remember)
        return stored

    def drop(self, scenario: Scenario) -> None:
        with self._lock:
            self._handed.pop(scenario.session, None)

    def no_result(self, why: str) -> None:
        with self._lock:
            self._handed[f"no-result-{len(self._handed)}"] = _Handed(scenario="", refused=why)

    def tally(self) -> _Tally:
        self._queue.drain()
        tally = _Tally()
        with self._lock:
            handed = list(self._handed.values())
        for each in handed:
            if each.refused is not None:
                tally.missing.append(each.refused)
            elif each.stored is None:
                tally.missing.append(f"Scenario {each.scenario} was never reported.")
            elif each.stored.exception() is not None:
                tally.missing.append(str(each.stored.exception()))
            else:
                tally.stored += 1
        return tally


@dataclass
class _Tally:
    stored: int = 0
    missing: list[str] = field(default_factory=list)


def _complete(tally: _Tally) -> None:
    if tally.missing:
        lines = "\n".join(f"- {line}" for line in dict.fromkeys(tally.missing))
        raise ReportError(
            f"Measured Intelligence has no result for {len(tally.missing)} of the scenarios this process ran:\n{lines}"
        )


class Run:
    """An offline run, open: its id, the model it serves, its scenarios, and how it closes. As a context manager, it
    closes when the block ends."""

    def __init__(self, api: client.ReportApi, opened: Mapping[str, Any], workload: str) -> None:
        self._api = api
        self.id: str = opened["run"]
        self.model: str = opened["model"]
        """The model the run's agent is served."""
        self.header = header_of(self.id, workload, self.model)
        """The `x-measured-eval` header's value, which each of the run's model calls carries with its session's."""
        self._opener: str = opened["opener"]
        self._reporting = _Reporting(api, self.id, self.header)
        self._closing = threading.Lock()
        self._closed = False
        self._failure: ReportError | None = None

    def scenario(self, id: str, *, session: str | None = None) -> Scenario:
        """A run of scenario `id`, with headers of its own. Its session is one minted for it, or `session`, the agent's
        own session id, for an agent that names its sessions: 8 to 128 letters, digits, `_` or `-`. Raises
        `ReportError` when it isn't one."""
        return self._reporting.scenario(id, session)

    def no_result(self, why: str) -> None:
        """Counts a run of a scenario that has no result, `why` saying so: `close()` raises naming it. For an
        integration that finds a result it can't build, such as an episode with no trace of the agent's seat."""
        self._reporting.no_result(why)

    def close(self) -> None:
        """Sends the reports left, closes the run for this process, and prints its id and how to read it. A run several
        processes share completes once each has closed it; one that never closes (it crashed) leaves the run open.
        Raises `ReportError`, naming them, when a scenario this process ran has no result: its report was refused, or
        never sent. Called again, it answers as it did the first time; a report after it raises."""
        with self._closing:
            if not self._closed:
                self._failure = self._close()
                self._closed = True
        if self._failure is not None:
            raise self._failure

    def _close(self) -> ReportError | None:
        try:
            tally = self._reporting.tally()
            stored = tally.stored
            client.patiently(lambda: self._api.close(self.id, self._opener), client.unsure)
            results = "" if stored == 0 else f", with {stored} result{'' if stored == 1 else 's'} from here"
            print(
                f"Measured Intelligence: closed run {self.id}{results}. Read it with `measured runs show {self.id}`.",
                flush=True,
            )
            _complete(tally)
        except client.Refusal as refusal:
            return ReportError(str(refusal))
        except ReportError as error:
            return error
        finally:
            self._api.shut()
        return None

    def __enter__(self) -> Run:
        return self

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, traceback: TracebackType | None
    ) -> None:
        self.close()


def open_run(
    workload: str,
    taskset: str,
    *,
    model: str | None = None,
    labels: Mapping[str, str] | None = None,
    key: str | None = None,
    source: str | None = None,
    api_key: str | None = None,
    url: str | None = None,
) -> Run:
    """Opens an offline run of the suite's `taskset` (its first run creates it) of `workload` (which must exist), and
    answers it. Raises `ReportError` when the key is missing, or Measured Intelligence refuses the run: a 429 is waited
    out first.

    - `model`: any model of the workload's pool; left out, `MEASURED_EVAL_MODEL`, or else the workload's primary.
    - `labels`: the run's labels, such as the commit and branch it ran at.
    - `key`: `MEASURED_EVAL_KEY`, or on GitHub Actions, GitLab, CircleCI or Buildkite the id of the workflow run the
      job is part of, so a CI's jobs share one run, or else one of this open's own. A retried job on GitLab or
      Buildkite keeps that id, so it reports into the same run: set `MEASURED_EVAL_KEY` to tell its attempts apart.
    - `source`: `MEASURED_EVAL_SOURCE`, or `ci` when `CI` is set (to anything but `0` or `false`), and `local`
      otherwise.
    - `api_key`: `MEASURED_API_KEY`; `url`: `MEASURED_URL`, or `https://measured.dev`.
    """
    found = environment.endpoint(os.environ, api_key=api_key, url=url)
    if found is None:
        raise ReportError(environment.MISSING_KEY)
    chosen = environment.choose(os.environ, model=model, key=key, source=source)
    if chosen.source not in ("ci", "local"):
        raise ReportError(f"A run's source is `ci` or `local`, not {chosen.source!r}: set MEASURED_EVAL_SOURCE to one.")
    if chosen.key is not None and not 1 <= len(chosen.key) <= 200:
        raise ReportError(f"A run's key is 1 to 200 characters: {chosen.key!r} isn't.")
    body: dict[str, Any] = {"taskset": f"{workload}/{taskset}", "key": chosen.key or str(uuid.uuid4())}
    if chosen.model is not None:
        body["model"] = chosen.model
    if labels:
        body["labels"] = dict(labels)
    body["source"] = chosen.source
    api = client.ReportApi(found)
    try:
        opened = client.patiently(lambda: api.open(body), client.busy)
    except client.Refusal as refusal:
        api.shut()
        raise ReportError(str(refusal)) from None
    return Run(api, opened, workload)
