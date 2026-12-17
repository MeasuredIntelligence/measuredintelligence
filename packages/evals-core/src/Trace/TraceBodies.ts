import { Context, Effect, Layer, Schema } from "effect"
import type { TraceId } from "../Ids.ts"
import type * as Message from "../Verifiers/Message.ts"

export class BodyError extends Schema.TaggedError<BodyError>()("TraceBodyError", {
  reason: Schema.Literals(["Unavailable", "NotFound", "Overloaded"]),
  cause: Schema.Defect()
}) {}

export class TraceBodies extends Context.Service<TraceBodies, {
  readonly reply: (trace: TraceId) => Effect.Effect<Message.Assistant, BodyError>
}>()("@measuredintelligence/evals-core/Trace/TraceBodies") {}

export const layerInline: Layer.Layer<TraceBodies> = Layer.succeed(TraceBodies)({
  reply: Effect.fn("TraceBodies.reply")((trace: TraceId) =>
    Effect.fail(new BodyError({ reason: "NotFound", cause: trace }))
  )
})

export const layerMemory = (replies: ReadonlyMap<TraceId, Message.Assistant>): Layer.Layer<TraceBodies> =>
  Layer.succeed(TraceBodies)({
    reply: Effect.fn("TraceBodies.reply")(function*(trace: TraceId) {
      const found = replies.get(trace)

      if (found === undefined) return yield* new BodyError({ reason: "NotFound", cause: trace })

      return found
    })
  })
