import { Context, type Effect, Schema } from "effect"
import { JudgeCallId, ScorerName } from "../Ids.ts"
import type * as ClientRequest from "../Inference/ClientRequest.ts"
import type * as TaskConfig from "./TaskConfig.ts"
import * as Trace from "./Trace.ts"

export const JudgeCalls = Schema.Array(JudgeCallId).annotate({ identifier: "JudgeCalls" })

export const Scores = Schema.Struct({
  rewards: Trace.Rewards,
  metrics: Trace.Metrics,
  judgeCalls: Schema.optional(JudgeCalls),
  cut: Schema.optional(Schema.Array(ScorerName)),
  unseen: Schema.optional(Schema.Array(ScorerName)),
  disagreed: Schema.optional(Schema.NonEmptyArray(ScorerName))
}).annotate({ identifier: "VerifierScores" })

export type Scores = typeof Scores.Type

export class VerifierError extends Schema.TaggedError<VerifierError>()("VerifierError", {
  reason: Schema.Literals(["Unavailable", "Unsupported", "Failed"]),
  scorer: ScorerName,
  cause: Schema.Defect()
}) {}

export class Verifiers extends Context.Service<Verifiers, {
  readonly score: (request: {
    readonly config: TaskConfig.TaskConfig
    readonly attempt: Trace.Trace
    readonly concurrency: number
  }) => Effect.Effect<Scores, VerifierError | ClientRequest.ProduceError>
}>()("@measuredintelligence/evals-core/Verifiers/Verifiers") {}
