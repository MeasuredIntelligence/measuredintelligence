import { Context, Effect, Layer, Ref, Schema } from "effect"
import { SecureRandom } from "effect/crypto"
import { JudgeCallId, type ModelId, type TraceId } from "../Ids.ts"
import type * as ClientRequest from "../Inference/ClientRequest.ts"
import type * as JudgeCall from "../Verifiers/JudgeCall.ts"
import type * as ModelCall from "../Verifiers/ModelCall.ts"
import type * as Trace from "../Verifiers/Trace.ts"

export class SinkError extends Schema.TaggedError<SinkError>()("TrialSinkError", {
  reason: Schema.Literals(["Unavailable", "Overloaded"]),
  cause: Schema.Defect()
}) {}

export interface Attempt {
  readonly trace: Trace.Trace & { readonly id: TraceId }
  readonly model: ModelId
  readonly completion: ClientRequest.Completion
}

export interface RecordedJudgeCall {
  readonly id: JudgeCallId
  readonly call: JudgeCall.JudgeCall
  readonly modelCall: ModelCall.ModelCall
}

export class TrialSink extends Context.Service<TrialSink, {
  readonly attempt: (attempt: Attempt) => Effect.Effect<void, SinkError>
  readonly judgeCall: (
    call: JudgeCall.JudgeCall,
    modelCall: ModelCall.ModelCall
  ) => Effect.Effect<JudgeCallId, SinkError>
}>()("@measuredintelligence/evals-core/Scoring/TrialSink") {}

export class Memory extends Context.Service<Memory, {
  readonly attempts: Effect.Effect<ReadonlyArray<Attempt>>
  readonly judgeCalls: Effect.Effect<ReadonlyArray<RecordedJudgeCall>>
}>()("@measuredintelligence/evals-core/Scoring/TrialSink/Memory") {}

export const layerNoop: Layer.Layer<TrialSink, never, SecureRandom.SecureRandom> = Layer.effect(
  TrialSink,
  Effect.gen(function*() {
    const random = yield* SecureRandom.SecureRandom

    return TrialSink.of({
      attempt: Effect.fn("TrialSink.attempt")(() => Effect.void),
      judgeCall: Effect.fn("TrialSink.judgeCall")(() => Effect.map(random.uuidV4(), JudgeCallId.make))
    })
  })
)

export const layerMemory: Layer.Layer<TrialSink | Memory, never, SecureRandom.SecureRandom> = Layer.effectContext(
  Effect.gen(function*() {
    const random = yield* SecureRandom.SecureRandom
    const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([])
    const judgeCalls = yield* Ref.make<ReadonlyArray<RecordedJudgeCall>>([])

    return Context.make(
      Memory,
      Memory.of({ attempts: Ref.get(attempts), judgeCalls: Ref.get(judgeCalls) })
    ).pipe(
      Context.add(
        TrialSink,
        TrialSink.of({
          attempt: Effect.fn("TrialSink.attempt")((attempt: Attempt) =>
            Ref.update(attempts, (all) => [...all, attempt])
          ),
          judgeCall: Effect.fn("TrialSink.judgeCall")(
            function*(call: JudgeCall.JudgeCall, modelCall: ModelCall.ModelCall) {
              const id = JudgeCallId.make(yield* random.uuidV4())
              yield* Ref.update(judgeCalls, (all) => [...all, { id, call, modelCall }])

              return id
            }
          )
        })
      )
    )
  })
)
