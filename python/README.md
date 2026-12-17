# measuredintelligence

Reports an eval suite's scenarios to Measured Intelligence. Your harness runs each scenario and scores it; its agent's
model calls go through Measured Intelligence's Gateway, which serves them with the model the run chose and records them.
The SDK opens a run, hands each scenario's agent its headers, reports what the suite scored, and closes the run, which
then reads with `measured runs show <run>`.

A run holds two things for each scenario it ran: its **result** (what the suite reported: whether it passed, its
rewards, the reasons for them) and its **calls** (the agent's model calls the Gateway recorded). A result can have no
calls (its agent called no model through the Gateway), and a session can have made calls but have no result (its report
was refused, or never sent): `measured runs` reads both.

```sh
pip install measuredintelligence
```

Python 3.10 or later. Its one dependency is [httpx](https://www.python-httpx.org/).

## A verifiers eval

Run the eval with `measured-verifiers`, naming the suite, then `vf-eval`'s own arguments:

```sh
measured-verifiers support-agent/refunds @ eval.toml
```

It opens the run, sets `MEASURED_EVAL_HEADER` to its header, runs `vf-eval` in the same process, reports each episode
as it finishes, and closes the run. The eval's agent seat calls the Gateway, naming the header in its client:

```toml
model = "measured/auto"

[env.agent.client]
type = "eval"
base_url = "https://api.measured.dev/v1"
api_key_var = "MEASURED_API_KEY"
headers_from_env = { x-measured-eval = "MEASURED_EVAL_HEADER" }
```

- The trace of the seat whose client names the header is one run of its episode's scenario. A trace of another seat (a
  simulated user, a judge) isn't reported. Give only the agent's seat the header, in its own client
  (`[env.agent.client]`): an episode in which more than one seat sends it (as each does when the eval's own client
  names it) isn't reported, and the run's close names it.
- verifiers sends each rollout's trace id as `X-Session-ID`, which is the session its calls are recorded under.
- A scenario's id is its task's `id`, or else its `name`, or else its index in the taskset, which holds only while the
  taskset's order does: give each task an `id`.
- Its rewards, metrics, judge calls and errors are the trace's, and its task the episode's.
- `measured-verifiers` reports what this invocation runs: a resumed eval (`--resume`) reports the rollouts it runs
  again, into a run of its own unless `MEASURED_EVAL_KEY` names the first one's key. With no arguments after the suite,
  `--help` or `--dry-run`, `vf-eval` runs no rollout, and no run is opened.
- An episode that can't be reported is printed and named when the run closes; the eval goes on. It exits with
  `vf-eval`'s code, or 1 when a scenario has no result, or when `vf-eval` wrote episodes `measured-verifiers` wasn't
  handed (a verifiers other than the one it was built against).

## A Harbor job

Run the job with the plugin, naming the suite:

```sh
harbor run --plugin measuredintelligence.evals.harbor:Report \
  --plugin-kwarg workload=support-agent --plugin-kwarg taskset=terminal-tasks ...
```

Your agent class sends the headers `headers(self.context_id)` gives on each of its model calls:

```python
from measuredintelligence.evals.harbor import headers


class SupportAgent(BaseAgent):
    async def run(self, instruction, environment, context):
        client = AsyncOpenAI(base_url=gateway_url, default_headers=headers(self.context_id))
        ...
```

- Each trial is one run of its task, whose name is the scenario's id. Its session is the trial's id (the agent's
  `context_id`), which is new for each attempt.
- Its rewards are the verifier's (`reward.json`), and each reward's reason is what its criteria said of it, from the
  trial's `verifier/reward-details.json` when the verifier wrote one (rewardkit does). An exception the trial recorded
  is one of its errors.
- The run's key is the job's id, which a resumed job keeps: it reopens its run and reports the trials it runs now.
  `--plugin-kwarg key=…` or `MEASURED_EVAL_KEY` names another; `model=…` and `source=…` name the run's model and source.
- The run opens before any trial runs, and a run that can't be opened stops the job. A trial that can't be reported
  is printed and named when the run closes; the job goes on.

## Any other harness

```python
from measuredintelligence.evals import open_run

with open_run("support-agent", "refunds", model="anthropic/claude-haiku-5-5") as run:
    scenario = run.scenario("refunds/over-the-limit")
    client = OpenAI(base_url=os.environ["MEASURED_GATEWAY_URL"], default_headers=dict(scenario.headers))
    # ... the agent runs ...
    scenario.report({"passed": False, "rewards": {"solved": {"score": 0}}, "reasons": {"solved": "..."}})
```

- `run.scenario(id, session=...)` takes the agent's own session id, for an agent that names its sessions.
- `scenario.report(result)` returns once Measured Intelligence stored it; reports are sent together, about once a
  second. `scenario.send(result)` queues it and returns a `concurrent.futures.Future` at once, for a harness that
  shouldn't wait (`await asyncio.wrap_future(scenario.send(result))` in asyncio). A report queued is sent: cancelling
  the wait (a timeout) doesn't take it back.
- `scenario.drop()` says a run of a scenario has no result to report (it was skipped), so the close doesn't ask for
  one.
- `run.close()` (or the end of the `with` block) sends what is left, prints the run's id and how to read it, and raises
  `ReportError` naming each scenario this process ran that has no result. A result that doesn't fit (a reward
  outside 0 to 1, a `NaN` in its task) raises at `send` or `report`, before it is queued, so it never sinks another
  scenario's report.

## What a result holds, and how it reads back

Each result is one run of one scenario, a `dict`. Every key is optional, but a result with neither `passed` nor a reward
says little.

| Key           | Shape                                  | What it holds                                                                                                                                                                                             |
| ------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `passed`      | `bool`                                 | The suite's own verdict. Left out, the run is judged by its scores alone.                                                                                                                                 |
| `rewards`     | `{name: {"score", "weight"?} \| None}` | `score` from 0 (fails) to 1 (passes); a score outside that is refused. `weight` from 0 to 1000, 1 when left out. `None` for a reward that didn't run. A suite that scores on another scale divides by it. |
| `metrics`     | `{name: float \| None}`                | What else the suite measures (turns, latency, its own cost): no bound.                                                                                                                                    |
| `reasons`     | `{name: str}`                          | Why a reward or metric got its value, by its name; at most 16,384 UTF-16 code units each.                                                                                                                 |
| `task`        | verifiers' `TaskData`                  | The scenario's prompt, what it expects, and any keys of the suite's; at most 256 KiB as JSON. Sent once per scenario, then by its id.                                                                     |
| `judge_calls` | verifiers' judge calls                 | Each judge exchange behind the scores, at most 64.                                                                                                                                                        |
| `errors`      | `[{"type", "message"}]`                | What failed while the scenario ran.                                                                                                                                                                       |

Neither integration rescales a score: a verifiers or Harbor reward outside 0 to 1 refuses its scenario before it is
sent, naming the reward. Divide it by its scale in the suite, or record it as a metric.

How Measured Intelligence reads them back:

- **A run of a scenario's score** is the weighted mean of its rewards: `solved` 0.25 (weight 1) and `polite` 1
  (weight 0.5) score 0.50.
- **`measured runs show <run>`** gives the mean of those scores over the run, the pass tally from `passed`, and for each
  reward its mean, median, how many runs scored it, how many runs and scenarios scored it below 1, and the reason
  given for its lowest score.
- **`measured runs verdicts <run>`** lists each reward of each run of a scenario with its reason; `--failed` keeps the
  runs `passed` says failed, `--below <n>` and `--check <name>` filter by reward.
- **`measured runs trace <run> <scenario>`** shows one run whole: its task, each reward with its reason, its metrics and
  errors, and its calls.
- **`measured runs export <run>`** writes each run of a scenario as verifiers' `Episode`, which verifiers and prime-rl
  load.

Metrics are shown per run, in `runs trace` and `runs export`; `runs show` doesn't add them up.

## Handing the agent its headers

Every model call of a scenario's agent carries its headers, which the Gateway reads the run and the scenario from. Any
of three ways:

- as its model client's default headers (`default_headers=dict(scenario.headers)`);
- on each request (`extra_headers=dict(scenario.headers)`);
- through `measuredintelligence.evals.httpx`'s transport, for a client built once, at module scope, which adds the
  current scenario's:

  ```python
  import httpx
  from measuredintelligence.evals.httpx import Transport  # AsyncTransport for an httpx.AsyncClient

  client = OpenAI(base_url=os.environ["MEASURED_GATEWAY_URL"], http_client=httpx.Client(transport=Transport()))

  with scenario.current():
      agent(client, "Refund invoice inv_123")
  ```

  The current scenario is the one whose `current()` block the call is made within, in the same thread or asyncio task,
  or one started within it. A call through it outside a scenario is refused, rather than recorded as anything but the
  run's.

Only the system under test's clients carry them: never a judge's, or a simulated user's.

The agent sends model `measured/auto`, as it does in production. The headers name the run's workload, so a call that
names none is served the run's model. One that names another workload (`x-workload`, or `measured/auto:<workload>`),
such as a second agent the first calls, is served that workload's primary, and is recorded under the run too.

## The environment

| Variable               | What it says                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `MEASURED_API_KEY`     | the org's API key, the one its agent calls the Gateway with. Required                                |
| `MEASURED_URL`         | where Measured Intelligence is served: `https://measured.dev` when unset                             |
| `MEASURED_EVAL_MODEL`  | the model the run serves, any of the workload's pool, when the code names none: its primary if unset |
| `MEASURED_EVAL_KEY`    | the key the suite's processes share one run by (below)                                               |
| `MEASURED_EVAL_SOURCE` | `ci` or `local`, where the code names none                                                           |

A CI matrix over models sets `MEASURED_EVAL_MODEL` per job, with no change to the code.

## One run per invocation, on CI

Shards, workers and matrix jobs of one CI run report to one run: each opens it by the same key, taskset and model, and
it completes once each has closed it. The key is the CI's own id for the workflow run:

- GitHub Actions: the run's id and attempt, so re-running failed jobs is a new run, holding only the jobs run again;
- GitLab CI: the pipeline's id; CircleCI: the workflow's; Buildkite: the build's. A retried job there keeps that id,
  so it reports into the same run, and its scenarios gain repeats. Set `MEASURED_EVAL_KEY` to tell its attempts apart;
- Jenkins and Azure Pipelines don't set `CI`: set `MEASURED_EVAL_SOURCE=ci`, and `MEASURED_EVAL_KEY` to the pipeline
  run's id.

Elsewhere, each invocation opens a run of its own. A fixed `MEASURED_EVAL_KEY` opens the same run every time, again once
it completed, so make it unique per invocation. A Harbor job's run is keyed by the job's id instead (above).

A run records where it ran: `ci` when `CI` is set (to anything but `0` or `false`), and `local` otherwise. A suite's
history leaves local runs out unless asked for them.

## License

Apache-2.0.
