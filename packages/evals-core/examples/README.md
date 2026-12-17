# Local Shadow-Replay Examples

Runnable examples showing how to replay and score a multi-turn tool-calling conversation locally with
`@measuredintelligence/evals-core` and Measured Intelligence's Gateway.

## Plain TypeScript (`async`/`await`)

Calls `ReplayEnv.run` from standard `async`/`await` TypeScript using `Effect.runPromise` at the boundary and
`ModelClient.layerMeasured` for inference:

```sh
MEASURED_API_KEY=... bun packages/evals-core/examples/plain-typescript.ts
```

## Effect

Runs the same shadow replay idiomatically inside an Effect program (`Effect.gen`, `Config`, `NodeRuntime.runMain`):

```sh
MEASURED_API_KEY=... bun packages/evals-core/examples/measured-replay.ts
```

## Environment variables

- `MEASURED_API_KEY` (required): Measured Intelligence API key.
- `MEASURED_GATEWAY_URL` (optional): Override the gateway base URL (defaults to `https://api.measured.dev`).
- `CANDIDATE_MODEL` (optional): Candidate model to replay (defaults to `openai/gpt-4o-mini`).
- `JUDGE_MODEL` (optional): Judge model for equivalence scoring (defaults to `openai/gpt-4o-mini`).
