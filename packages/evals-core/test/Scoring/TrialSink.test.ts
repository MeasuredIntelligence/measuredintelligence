import { describe, expect, it } from "@effect/vitest"
import {
  ChatCompletions,
  Graph,
  Ids,
  type JudgeCall,
  type Message,
  type ModelCall,
  Time,
  type Tool,
  TrialSink
} from "@measuredintelligence/evals-core"
import { Effect, Layer, type Schema } from "effect"
import { SecureRandom } from "effect/crypto"

const model = Ids.ModelId.make("dummy/model")

const attemptOf = (
  id: string,
  content: string,
  options: {
    readonly promptMessages?: ReadonlyArray<Message.Message>
    readonly tools?: ReadonlyArray<Tool.Tool>
    readonly call?: ModelCall.ModelCall
    readonly info?: Readonly<Record<string, Schema.Json>>
  } = {}
): TrialSink.Attempt => {
  const traceId = Ids.TraceId.make(id)
  const reply: Message.Assistant = { role: "assistant", content }
  const call: ModelCall.ModelCall = options.call ?? { model: "dummy/served", finish_reason: "stop" }
  const promptMessages = options.promptMessages ?? []
  const tools = options.tools ?? []

  const commit = Graph.commitTurn(
    new Map(),
    Graph.prepareTurn(new Map(), promptMessages, tools),
    reply,
    Ids.NodeId.make(0)
  )

  return {
    model,
    trace: {
      id: traceId,
      task: { type: "ReplayTask", data: {} },
      agent: { config: {} },
      tools,
      nodes: commit.nodes.map(({ node }) => node),
      calls: [{ ...call, node: commit.node }],
      info: options.info ?? {}
    },
    completion: { reply, call, firstTokenMs: Time.Millis.make(12) }
  }
}

const judgeCallOf = (name: string, content: string): JudgeCall.JudgeCall => ({
  name: Ids.ScorerName.make(name),
  request: {
    model,
    messages: [{ role: "user", content: ChatCompletions.Text.make(`prompt for ${name}`) }]
  },
  response: {
    message: {
      role: "assistant",
      content,
      reasoning_content: null,
      tool_calls: null,
      provider_state: null
    },
    parsed: { reason: "dummy", verdict: "yes" },
    usage: null
  }
})

describe("TrialSink", () => {
  it.effect("layerMemory records attempts and judge calls in order with distinct ids", () =>
    Effect.gen(function*() {
      const sink = yield* TrialSink.TrialSink
      const memory = yield* TrialSink.Memory

      const firstAttempt = attemptOf("00000001-0000-4000-8000-000000000001", "first reply")
      const secondAttempt = attemptOf("00000002-0000-4000-8000-000000000002", "second reply")
      const firstCall = judgeCallOf("first_judge", "first verdict")
      const secondCall = judgeCallOf("second_judge", "second verdict")

      const firstModelCall: ModelCall.ModelCall = {
        model: "dummy/judge",
        finish_reason: "stop",
        time: { start: 1, end: 2 }
      }

      const secondModelCall: ModelCall.ModelCall = {
        model: "dummy/judge",
        finish_reason: "stop",
        time: { start: 3, end: 4 }
      }

      yield* sink.attempt(firstAttempt)
      yield* sink.attempt(secondAttempt)

      const firstId = yield* sink.judgeCall(firstCall, firstModelCall)
      const secondId = yield* sink.judgeCall(secondCall, secondModelCall)

      expect(firstId).not.toBe(secondId)
      expect(yield* memory.attempts).toEqual([firstAttempt, secondAttempt])
      expect(yield* memory.judgeCalls).toEqual([
        { id: firstId, call: firstCall, modelCall: firstModelCall },
        { id: secondId, call: secondCall, modelCall: secondModelCall }
      ])
    }).pipe(Effect.provide(TrialSink.layerMemory.pipe(Layer.provide(SecureRandom.layerWebCrypto)))))

  it.effect("layerNoop drops attempts and mints distinct ids for judge calls", () =>
    Effect.gen(function*() {
      const sink = yield* TrialSink.TrialSink
      const call = judgeCallOf("dummy_judge", "verdict")
      const modelCall: ModelCall.ModelCall = { model: "dummy/judge", finish_reason: "stop" }

      yield* sink.attempt(attemptOf("00000001-0000-4000-8000-000000000001", "reply"))
      const firstId = yield* sink.judgeCall(call, modelCall)
      const secondId = yield* sink.judgeCall(call, modelCall)

      expect(firstId).not.toBe(secondId)
    }).pipe(Effect.provide(TrialSink.layerNoop.pipe(Layer.provide(SecureRandom.layerWebCrypto)))))
})
