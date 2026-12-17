import { describe, expect, it } from "@effect/vitest"
import { Ids, type Message, type ModelCall, ModelClient, Tool } from "@measuredintelligence/evals-core"
import { ModelClient as TestModelClient } from "@measuredintelligence/evals-core/testing"
import { Effect, Layer, Redacted, Ref, type Schema } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { runReplay } from "../../examples/measured-replay.ts"
import { runPlainReplay } from "../../examples/plain-typescript.ts"

const CANDIDATE = Ids.ModelId.make("dummy/candidate")

const JUDGE = Ids.ModelId.make("dummy/judge")

const API_KEY = Redacted.make("test_measured_key")

const jsonResponse = (body: Schema.Json): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" }
  })

const completionPayload = (message: Schema.JsonObject, model = "dummy/candidate"): Schema.JsonObject => ({
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1_760_000_000,
  model,
  choices: [{ index: 0, message, finish_reason: "stop" }],
  usage: { prompt_tokens: 24, completion_tokens: 8, total_tokens: 32 }
})

describe("local shadow-replay examples", () => {
  describe("measured-replay", () => {
    it.effect("replays and scores the multi-turn tool conversation over TestModelClient.layerScripted", () =>
      Effect.gen(function*() {
        const toolReply: Message.Assistant = {
          role: "assistant",
          tool_calls: [{ id: "cand_1", name: Tool.Name.make("get_order"), arguments: "{\"order_id\": 123}" }]
        }

        const finalReply: Message.Assistant = {
          role: "assistant",
          content: "Order 123 has shipped and should arrive tomorrow."
        }

        const judgeReply: Message.Assistant = {
          role: "assistant",
          content: JSON.stringify({ reason: "matches shipping status and ETA", verdict: "yes" })
        }

        const candidateCall: ModelCall.ModelCall = {
          model: CANDIDATE,
          finish_reason: "stop",
          usage: { prompt_tokens: 40, completion_tokens: 12 }
        }

        const judgeCall: ModelCall.ModelCall = {
          model: JUDGE,
          finish_reason: "stop",
          usage: { prompt_tokens: 90, completion_tokens: 18 }
        }

        const scripted = TestModelClient.layerScripted([
          Effect.succeed({ reply: toolReply, call: candidateCall }),
          Effect.succeed({ reply: finalReply, call: candidateCall }),
          Effect.succeed({ reply: judgeReply, call: judgeCall })
        ])

        const result = yield* Effect.gen(function*() {
          const replay = yield* runReplay(CANDIDATE, JUDGE)
          const requests = yield* (yield* TestModelClient.Recorded).requests

          return { ...replay, requests }
        }).pipe(Effect.provide(scripted))

        expect(result.ran.failures).toEqual([])
        expect(result.ran.outcome.attempts).toHaveLength(2)
        expect(result.ran.outcome.scores).toEqual({ replies: 1 })
        expect(result.ran.outcome.firstDivergence).toBeNull()
        expect(result.attempts).toHaveLength(2)
        expect(result.judgeCalls).toHaveLength(1)
        expect(result.requests.map(({ model }) => model)).toEqual([CANDIDATE, CANDIDATE, JUDGE])
      }))

    it.effect("runs the same replay end-to-end through ModelClient.layerMeasured over a fake HttpClient", () =>
      Effect.gen(function*() {
        const responses: ReadonlyArray<Schema.JsonObject> = [
          completionPayload({
            role: "assistant",
            content: null,
            tool_calls: [{
              id: "cand_1",
              type: "function",
              function: { name: "get_order", arguments: "{\"order_id\":123}" }
            }]
          }),
          completionPayload({
            role: "assistant",
            content: "Order 123 has shipped and arrives tomorrow."
          }),
          completionPayload(
            {
              role: "assistant",
              content: JSON.stringify({ reason: "equivalent order status and ETA", verdict: "yes" })
            },
            "dummy/judge"
          )
        ]

        const index = yield* Ref.make(0)

        const fakeHttp = HttpClient.make((httpRequest) =>
          Effect.gen(function*() {
            const current = yield* Ref.getAndUpdate(index, (n) => n + 1)
            const payload = responses[current]

            if (payload === undefined) {
              return yield* Effect.die(new Error(`unexpected request #${current + 1}`))
            }

            return HttpClientResponse.fromWeb(httpRequest, jsonResponse(payload))
          })
        )

        const clientLayer = ModelClient.layerMeasured({
          apiKey: API_KEY,
          baseUrl: "https://api.measured.test"
        }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttp)))

        const result = yield* runReplay(CANDIDATE, JUDGE).pipe(Effect.provide(clientLayer))

        expect(result.ran.failures).toEqual([])
        expect(result.ran.outcome.attempts).toHaveLength(2)
        expect(result.ran.outcome.scores).toEqual({ replies: 1 })
        expect(result.ran.outcome.firstDivergence).toBeNull()
        expect(result.attempts).toHaveLength(2)
        expect(result.judgeCalls).toHaveLength(1)
      }))
  })

  describe("plain-typescript", () => {
    it("replays and scores from plain async/await TypeScript via Effect.runPromise", async () => {
      const toolReply: Message.Assistant = {
        role: "assistant",
        tool_calls: [{ id: "cand_1", name: Tool.Name.make("get_order"), arguments: "{\"order_id\": 123}" }]
      }

      const finalReply: Message.Assistant = {
        role: "assistant",
        content: "Order 123 has shipped and should arrive tomorrow."
      }

      const judgeReply: Message.Assistant = {
        role: "assistant",
        content: JSON.stringify({ reason: "matches shipping status and ETA", verdict: "yes" })
      }

      const candidateCall: ModelCall.ModelCall = {
        model: CANDIDATE,
        finish_reason: "stop",
        usage: { prompt_tokens: 40, completion_tokens: 12 }
      }

      const judgeCall: ModelCall.ModelCall = {
        model: JUDGE,
        finish_reason: "stop",
        usage: { prompt_tokens: 90, completion_tokens: 18 }
      }

      const modelClient = TestModelClient.layerScripted([
        Effect.succeed({ reply: toolReply, call: candidateCall }),
        Effect.succeed({ reply: finalReply, call: candidateCall }),
        Effect.succeed({ reply: judgeReply, call: judgeCall })
      ])

      const summary = await runPlainReplay({ candidate: CANDIDATE, judge: JUDGE, modelClient })

      expect(summary).toEqual({
        candidate: CANDIDATE,
        attempts: 2,
        scores: { replies: 1 },
        firstDivergence: null,
        failures: 0
      })
    })
  })
})
