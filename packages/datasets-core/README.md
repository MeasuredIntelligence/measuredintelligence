# `@measuredintelligence/datasets-core`

Portable, learner-agnostic SFT dataset primitives from [Measured Intelligence](https://measuredintelligence.ai), built over
`@measuredintelligence/evals-core`'s verifiers conversation format.

## What is in this package

- **`Replay`**: Extract scored replies (`selectReply`, `answer`) from a verifiers `Trace` + `ReplayEnv.Attempt`, compare a passing subject against a failing one (`grades`, `compare`), and track coverage (`coverage`).
- **`Example`**: Validate and prepare canonical `Example` records (`prepare`), apply patches or full replacements (`edit`), derive grouping and deterministic splits (`group`, `split`, `assign`), and check declared tool schemas (`Facts`).
- **`Export`**: Pure adapters from canonical `Example` records to standard interchange shapes (or write your own `(example: Example) => ...` for any learner):
  - `messages` — Chat Completions `messages` + `tools` rows (with `reasoning: "none" | "target" | "all"`)
  - `promptCompletion` — per-target `{ prompt, completion, tools }` rows for completion-only loss masking (with `reasoning` and `toolArguments: "string" | "object"`)

## Quickstart

Run the standalone refund example locally (no API key or cloud account required):

```sh
bun packages/datasets-core/examples/refund.ts
```

It decodes [`examples/refund.jsonl`](./examples/refund.jsonl), validates the conversation and tool arguments with `Example.prepare`, and demonstrates adapting the canonical `Example` into `messages` and `promptCompletion` rows.

## Entrypoints

- `@measuredintelligence/datasets-core` — full portable runtime (`Example`, `Replay`, `Export`)
- `@measuredintelligence/datasets-core/schemas` — browser-safe schemas only (`Example`, `Replay`, `Export`)
