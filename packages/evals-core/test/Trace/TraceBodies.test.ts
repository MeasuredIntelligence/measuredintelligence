import { describe, expect, it } from "@effect/vitest"
import { Ids, type Message, TraceBodies } from "@measuredintelligence/evals-core"
import { Effect } from "effect"

const first = Ids.TraceId.make("00000001-0000-4000-8000-000000000001")

const second = Ids.TraceId.make("00000002-0000-4000-8000-000000000002")

const missing = Ids.TraceId.make("00000003-0000-4000-8000-000000000003")

const firstReply: Message.Assistant = { role: "assistant", content: "dummy first reply" }

const secondReply: Message.Assistant = { role: "assistant", content: "dummy second reply" }

describe("TraceBodies", () => {
  it.effect("layerInline fails with NotFound for any trace", () =>
    Effect.gen(function*() {
      const bodies = yield* TraceBodies.TraceBodies
      const error = yield* Effect.flip(bodies.reply(first))

      expect(error).toBeInstanceOf(TraceBodies.BodyError)
      expect(error._tag).toBe("TraceBodyError")
      expect(error.reason).toBe("NotFound")
    }).pipe(Effect.provide(TraceBodies.layerInline)))

  it.effect("layerMemory returns stored replies and fails with NotFound for unknown traces", () =>
    Effect.gen(function*() {
      const bodies = yield* TraceBodies.TraceBodies

      expect(yield* bodies.reply(first)).toEqual(firstReply)
      expect(yield* bodies.reply(second)).toEqual(secondReply)

      const error = yield* Effect.flip(bodies.reply(missing))
      expect(error).toBeInstanceOf(TraceBodies.BodyError)
      expect(error._tag).toBe("TraceBodyError")
      expect(error.reason).toBe("NotFound")
    }).pipe(
      Effect.provide(
        TraceBodies.layerMemory(
          new Map([
            [first, firstReply],
            [second, secondReply]
          ])
        )
      )
    ))
})
