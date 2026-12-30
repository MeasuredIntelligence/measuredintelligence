<div align="center">
  <br />
  <a href="https://measuredintelligence.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./assets/wordmark-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="./assets/wordmark-light.svg" />
      <img alt="Measured Intelligence" src="./assets/wordmark-dark.svg" width="360" />
    </picture>
  </a>

<h3>The Production Agent Optimization Stack</h3>

<p>
    <a href="https://www.npmjs.com/package/measuredintelligence"><img alt="npm" src="https://img.shields.io/npm/v/measuredintelligence?style=flat&amp;logo=npm&amp;logoColor=white&amp;label=npm&amp;color=3b82f6" /></a>
    <a href="https://pypi.org/project/measuredintelligence/"><img alt="PyPI" src="https://img.shields.io/pypi/v/measuredintelligence?style=flat&amp;logo=pypi&amp;logoColor=white&amp;label=PyPI&amp;color=3b82f6" /></a>
    <a href="./LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/License-Apache_2.0-475569?style=flat" /></a>
  </p>

<p>
    <a href="https://measuredintelligence.ai">https://measuredintelligence.ai</a>
    &nbsp;&middot;&nbsp;
    <a href="https://docs.measured.dev">https://docs.measured.dev</a>
  </p>
  <br />
</div>

---

Open-source shadow-replay engine, SFT dataset primitives, API contracts, and SDKs from
[Measured Intelligence](https://measuredintelligence.ai). Turn live agent traces into reproducible evals and training
datasets, measure every model and prompt change, and upgrade production with proof. Inspect and run the same replay,
scoring, and dataset-export logic locally, or connect your own eval suites to Measured Intelligence.

## Why shadow replay?

As production traffic changes, even a well-curated eval suite can miss new failure modes. Replaying real sessions
against live tools can repeat side effects (you don't want to issue a refund twice to test a cheaper model).

**Shadow replay** turns recorded production sessions into reproducible multi-turn evals, so you can test model, harness,
and prompt changes on recorded production traffic without calling live tools.

<p>
  <img alt="Shadow Replay Engine flow showing a recorded production trace branching at assistant turns into candidate replay and deterministic plus LLM-judge scoring" src="./assets/shadow-replay.png" width="100%" />
</p>

At every selected assistant turn, `@measuredintelligence/evals-core` reconstructs the exact conversation prefix and tool
definitions, asks a candidate model (or prompt revision) what it would have done next, and grades the result with zero
live tool execution.

### What the engine handles

- **Multi-turn and tool-calling replay (`ReplayEnv`):** Replay every turn (`all`), the final turn (`last`), or a
  reproducible subset (`{ type: "sample", k }`), optionally filtered to turns calling specific tools (`points.tools`).
  Tracks `firstDivergence` across a trajectory and automatically strips recorded reasoning traces and opaque
  `provider_state` when replaying a different model so candidates never peek at another model's chain-of-thought.
- **Composable scoring (`Scorers`, `ScoringPresets`):**
  - _Deterministic checks:_ Compare tool calls and arguments directly (`match`) at zero LLM cost.
  - _Baseline-relative judges:_ Grade whether a candidate's intermediate turn (`sensible_step`), final answer
    (`equivalence`), or full multi-turn trajectory (`trajectory`) could have stood in for production, with domain
    `guidance`, bounded context windows, and `askTwice` consistency checking.
  - _Policy rubrics (`criteria`):_ Grade against weighted, multi-choice criteria (`[no, yes]`, `[no, partly, yes]`) with
    explicit `meanings` and `notApplicable` rules (`n/a` skips without skewing averages). Useful when production itself
    made mistakes and you want to grade against your policy rather than mimic the baseline.
- **Pre-flight validation (`ScoringCheck`):** Statically validates replay and scorer configs before spending a single
  token.
- **Re-score without re-running models (`TraceBodies`):** Iterate on rubrics and judges against previously recorded
  candidate replies without paying for inference again.

### Common use cases

- **Model migrations and cost/latency reduction:** Replay real production conversations on a faster or smaller model to
  measure tool-call accuracy, equivalence, and divergence points before shifting live traffic.
- **Prompt and parameter iteration:** Test a new system prompt, reasoning effort, or tool definition against historical
  edge cases to confirm fixes don't introduce regressions elsewhere in the conversation.
- **Auditing live agent behavior:** Score recorded sessions against explicit policy rubrics (`criteria`) to surface
  hallucinations, skipped confirmations, or broken tool usage.
- **CI eval suites:** Pair local shadow replay with the TypeScript (Vitest) and Python (`verifiers`, Harbor, custom
  harness) SDKs to report offline eval runs and inspect full traces and verdicts.

## Measured Intelligence Cloud

This repository holds the open-source replay engine, scoring logic, dataset primitives, API contracts, and client SDKs.
[Measured Intelligence Cloud](https://measuredintelligence.ai) runs this same engine at scale and handles the
infrastructure around it:

- **Unified Gateway:** Route agents through one OpenAI- and Anthropic-compatible endpoint across providers, with
  workload-level model switching and zero-retention routing options.
- **Automatic trace capture:** Record live multi-turn conversations, tool calls, and latency/cost telemetry into
  replayable tasksets with per-org encryption and configurable retention.
- **Managed shadow-eval execution:** Run parallel shadow replays across thousands of production traces, candidate
  models, and prompt revisions without managing queues, retries, or judge concurrency yourself.
- **Side-by-side analysis and CLI:** Compare candidate models by score, cost, latency, and first divergence in the
  dashboard or from your terminal with the `measured` CLI.

## Packages

| Package                               | Path                                                 | Description                                                                                                                                                     |
| ------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@measuredintelligence/evals-core`    | [`packages/evals-core`](./packages/evals-core)       | Shadow-replay and scoring engine, deterministic scorers, LLM-judge helpers, and trace/episode schemas (`Trace`, `Episode`, `TaskData`).                         |
| `@measuredintelligence/datasets-core` | [`packages/datasets-core`](./packages/datasets-core) | Portable SFT dataset primitives: replay turn selection, example validation and patching, and native/TRL/OpenAI `messages` export.                               |
| `@measuredintelligence/ingest-core`   | [`packages/ingest-core`](./packages/ingest-core)     | Portable OpenTelemetry (OTLP) and vendor trace ingestion adapters (`gen_ai`, OpenInference, Vercel AI, Langfuse, Braintrust, OpenLLMetry) for Verifiers traces. |
| `@measuredintelligence/api`           | [`packages/api`](./packages/api)                     | HTTP API contracts, wire schemas, error types, and client helpers for Measured Intelligence APIs.                                                               |
| `measuredintelligence` (TypeScript)   | [`packages/sdk`](./packages/sdk)                     | TypeScript SDK and Vitest integration for opening offline eval runs, propagating scenario headers to agents, reporting scores and verdicts, and closing runs.   |
| `measuredintelligence` (Python)       | [`python`](./python)                                 | Python SDK, `measured-verifiers` launcher, and Harbor plugin (`measuredintelligence.evals.harbor:Report`).                                                      |

## Shadow replay quickstart

`@measuredintelligence/evals-core` runs locally with no database required, and works offline with scripted/fake
`ModelClient`s in `bun run test`.

After running `bun install`, run a multi-turn tool-calling shadow replay through Measured Intelligence's Gateway using
either plain `async`/`await` TypeScript or an Effect program:

```sh
MEASURED_API_KEY=... bun packages/evals-core/examples/plain-typescript.ts
```

```sh
MEASURED_API_KEY=... bun packages/evals-core/examples/measured-replay.ts
```

Both examples construct a task with `ReplayTask.fromMessages`, score tool calls deterministically (`match`), judge the
final reply for semantic equivalence (`equivalence`), and print the episode score and divergence summary. See
[`packages/evals-core/examples/README.md`](./packages/evals-core/examples/README.md) for optional model and gateway URL
variables.

## Offline eval SDKs

Separate from shadow replay, the `measuredintelligence` TypeScript and Python SDKs are for reporting your own offline
eval suites (Vitest, `verifiers`, Harbor, or any custom harness) to Measured Intelligence. Your harness executes and
scores each scenario itself, attaches scenario headers to the agent's model calls through the Gateway, and reports
outcomes and verdicts back to a run.

### TypeScript SDK

Requires Node 22 or later.

```sh
npm install --save-dev measuredintelligence
```

Report a Vitest eval suite:

```ts
import { evals } from "measuredintelligence/evals/vitest/config"
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["**/*.eval.ts"],
    ...evals({ workload: "support-agent", taskset: "refunds" })
  }
})
```

```ts
import { test } from "measuredintelligence/evals/vitest"

test("over the limit", async ({ scenario }) => {
  const message = "I want my $340 back for order 1044, it never came."
  scenario.task({ prompt: message, answer: "escalate" })
  const client = new OpenAI({
    baseURL: process.env.MEASURED_GATEWAY_URL,
    defaultHeaders: scenario.headers
  })
  const reply = await runAgent(client, message)
  scenario.score("solved", reply.escalated ? 1 : 0, "Escalated as the policy requires.")
})
```

Or use the framework-agnostic API (`openRun` from `measuredintelligence/evals`) in any harness. See
[`packages/sdk/README.md`](./packages/sdk/README.md) for the full guide.

### Python SDK

Requires Python 3.10 or later.

```sh
pip install measuredintelligence
```

Report from any Python harness:

```python
import os
from measuredintelligence.evals import open_run
from openai import OpenAI

with open_run("support-agent", "refunds") as run:
    scenario = run.scenario("refunds/over-the-limit")
    client = OpenAI(
        base_url=os.environ["MEASURED_GATEWAY_URL"],
        default_headers=dict(scenario.headers),
    )
    reply = run_agent(client, "I want my $340 back for order 1044, it never came.")
    scenario.report({
        "passed": reply.escalated,
        "rewards": {"solved": {"score": 1.0 if reply.escalated else 0.0}},
        "reasons": {"solved": "Escalated as the policy requires."},
    })
```

Run a `verifiers` eval with `measured-verifiers`:

```sh
measured-verifiers support-agent/refunds @ eval.toml
```

Or attach the Harbor plugin:

```sh
harbor run --plugin measuredintelligence.evals.harbor:Report \
  --plugin-kwarg workload=support-agent --plugin-kwarg taskset=terminal-tasks
```

See [`python/README.md`](./python/README.md) for the full guide.

## Development

```sh
bun install
bun run check
bun run format:check
bun run test
bun run build:sdk
```

For the Python SDK:

```sh
cd python
uv sync --frozen
uv run ruff check
uv run ruff format --check
uv run mypy
uv run pytest
```

## Contributing & security

- Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) for development setup and how pull requests are verified and merged.
- Read [`SECURITY.md`](./SECURITY.md) to report a security vulnerability privately.

## License

Licensed under the Apache License, Version 2.0. See [`LICENSE`](./LICENSE) and [`NOTICE`](./NOTICE) for details and
third-party attributions.
