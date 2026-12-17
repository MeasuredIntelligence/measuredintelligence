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
npm install --save-dev measuredintelligence
```

Node 22 or later. The types use `fetch`'s, from `@types/node` (or a `lib` with `DOM`).

## A Vitest suite

A config of its own for the suite's files, apart from the unit tests' config, and the SDK's `test` in its files:

```ts
// vitest.evals.config.ts
import { evals } from "measuredintelligence/evals/vitest/config"
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: { include: ["**/*.eval.ts"], ...evals({ workload: "support-agent", taskset: "refunds" }) }
})
```

```ts
// refunds.eval.ts
import { test } from "measuredintelligence/evals/vitest"

test("over the limit", async ({ scenario }) => {
  const message = "I want my $340 back for order 1044, it never came."
  scenario.task({ prompt: message, answer: "escalate" })
  const client = new OpenAI({ baseURL: process.env.MEASURED_GATEWAY_URL, defaultHeaders: scenario.headers })
  // … the agent runs …
  scenario.score("solved", 1, "Escalated as the policy requires.")
})
```

Run it with `vitest run --config vitest.evals.config.ts`. Plain `vitest` watches, and each rerun is a run of its own.
Keep `evals()` out of the unit tests' config: its `globalSetup` and `provide` would replace theirs, and every unit
run would open a run, and need `MEASURED_API_KEY`.

- Each test is a scenario, its id the test's file and full name (`refunds.eval.ts > over the limit`).
- A test that passes reports `passed`, and one that fails its errors. Each attempt of a retried or repeated test is one
  more run of its scenario: one that passes on its third try reads 1 of 3.
- Its scores are those its body gives with `scenario.score`, and those vitest-evals keeps in `task.meta.eval`.
- `scenario.task(data)` sets the scenario's task (verifiers' `TaskData`: its prompt, what it expects, and any keys of
  the suite's). Send it: a changed task is a new revision of the scenario, which the reads tell apart.
- A test with `repeats: n` runs n + 1 times, each a run of its scenario. Prefer it to `retry`: a retried test runs
  again only after it failed, so its scenario's pass count leans on its failures.
- A config of several projects spreads `evals({ … })` into each project's `test`: each opens a run of its own suite.
- The run opens before any test runs, and a run that can't be opened fails the suite. In watch mode, each rerun is a
  run of its own.

## Any other harness

```ts
import { openRun } from "measuredintelligence/evals"

const run = await openRun({ workload: "support-agent", taskset: "refunds", model: "anthropic/claude-haiku-5-5" })
const scenario = run.scenario("refunds/over-the-limit")
const client = new OpenAI({ baseURL: process.env.MEASURED_GATEWAY_URL, defaultHeaders: scenario.headers })
// … the agent runs …
await scenario.report({ passed: false, rewards: { solved: { score: 0 } }, reasons: { solved: "…" } })
await run.close()
```

- `run.scenario(id, { session })` takes the agent's own session id, for an agent that names its sessions.
- `run.close()` sends what is left, prints the run's id and how to read it, and rejects naming each scenario this
  process ran that has no result.

## What a result holds, and how it reads back

Each result is one run of one scenario. Every field is optional, but a result with neither `passed` nor a reward says
little.

| Field        | Shape                                    | What it holds                                                                                                                                                                                             |
| ------------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `passed`     | `boolean`                                | The suite's own verdict. Left out, the run is judged by its scores alone.                                                                                                                                 |
| `rewards`    | `{ [name]: { score, weight? } \| null }` | `score` from 0 (fails) to 1 (passes); a score outside that is refused. `weight` from 0 to 1000, 1 when left out. `null` for a reward that didn't run. A suite that scores on another scale divides by it. |
| `metrics`    | `{ [name]: number \| null }`             | What else the suite measures (turns, latency, its own cost): no bound.                                                                                                                                    |
| `reasons`    | `{ [name]: string }`                     | Why a reward or metric got its value, by its name; at most 16,384 characters each.                                                                                                                        |
| `task`       | verifiers' `TaskData`                    | The scenario's prompt, what it expects, and any keys of the suite's; at most 256 KiB as JSON. Sent once per scenario, then by its id.                                                                     |
| `judgeCalls` | verifiers' judge calls                   | Each judge exchange behind the scores, at most 64.                                                                                                                                                        |
| `errors`     | `{ type, message }[]`                    | What failed while the scenario ran.                                                                                                                                                                       |

In the Vitest integration, `passed` is the test's outcome, `rewards` are `scenario.score(name, score, reason?)` calls
(and vitest-evals' scores), `task` is what `scenario.task(data)` set, and `errors` are the test's.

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

- as its model client's default headers (`defaultHeaders: scenario.headers`);
- on each request (`headers: scenario.headers`);
- through `fetch` from `measuredintelligence/evals`, for a client built once, at module scope, which adds the current
  scenario's:

  ```ts
  import { fetch } from "measuredintelligence/evals"

  const client = new OpenAI({ baseURL: process.env.MEASURED_GATEWAY_URL, fetch })

  // In a Vitest test of `measuredintelligence/evals/vitest`, the test's scenario is the current one. Elsewhere:
  await scenario.run(() => agent(client, "Refund invoice inv_123"))
  ```

  A call through it outside a scenario is refused, rather than recorded as anything but the run's.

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
it completed, so make it unique per invocation.

A run records where it ran: `ci` when `CI` is set (to anything but `0` or `false`), and `local` otherwise. A suite's
history leaves local runs out unless asked for them.
