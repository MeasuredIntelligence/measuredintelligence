import { describe, expect, it } from "@effect/vitest"
import {
  Episode,
  Ids,
  type JudgeCall,
  Message,
  type ModelCall,
  ReplayEnv,
  ReplayTask,
  Scorers,
  Tool,
  type Trace,
  TraceBodies,
  TrialSink
} from "@measuredintelligence/evals-core"
import { ModelClient as TestModelClient } from "@measuredintelligence/evals-core/testing"
import { Effect, Layer, Schema } from "effect"
import { SecureRandom } from "effect/crypto"

const candidate = Ids.ModelId.make("dummy/candidate")

const judge = Ids.ModelId.make("dummy/judge")

const runId = Ids.RunId.make("00000001-0000-4000-8000-000000000001")

const SEQUENTIAL = Ids.Bytes.make(1_000_000)

const tools = Schema.decodeUnknownSync(Schema.Array(Tool.Tool))([
  { name: "get_order", description: "Looks up an order.", parameters: { type: "object" } }
])

const messages = Schema.decodeUnknownSync(Schema.Array(Message.Message))([
  { role: "system", content: "You are a support agent." },
  { role: "user", content: "Where's order 123?" },
  { role: "assistant", tool_calls: [{ id: "call_1", name: "get_order", arguments: "{\"order_id\":123}" }] },
  { role: "tool", tool_call_id: "call_1", content: "{\"status\":\"shipped\"}" },
  { role: "assistant", content: "Order 123 has shipped." }
])

const judgeCallMeta = (promptTokens: number, completionTokens: number): ModelCall.ModelCall => ({
  model: judge,
  finish_reason: "stop",
  usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens }
})

const verdict = (reason: string, answer: string, promptTokens = 100, completionTokens = 20) =>
  Effect.succeed({
    reply: { role: "assistant" as const, content: JSON.stringify({ reason, verdict: answer }) },
    call: judgeCallMeta(promptTokens, completionTokens)
  })

describe("local shadow replay", () => {
  it.effect("replays assistant reasoning only to the recorded model and records the history each candidate saw", () =>
    Effect.gen(function*() {
      const original = Ids.ModelId.make("other/original")

      const history = messages.map((message): Message.Message =>
        message.role === "assistant"
          ? {
            ...message,
            reasoning_content: "private reasoning",
            provider_state: [{ type: "reasoning.encrypted", data: "opaque", format: "other-v1" }]
          }
          : message
      )

      const { data, recorded } = ReplayTask.fromMessages({ messages: history, tools, model: original })

      const config = yield* Schema.decodeEffect(ReplayEnv.Config)({
        id: "replay",
        points: { take: "last" },
        taskset: {},
        episode: { rewards: {}, metrics: {} }
      })

      const task = { data, config: ReplayEnv.taskConfig(config.taskset) }
      const points = ReplayEnv.points(config, data)

      const cases = [
        { model: candidate, expected: messages.slice(0, -1) },
        { model: original, expected: history.slice(0, -1) }
      ]

      for (const { model, expected } of cases) {
        const layer = Scorers.layer().pipe(
          Layer.provideMerge(Layer.mergeAll(
            TestModelClient.layerScripted([
              Effect.succeed({ reply: { role: "assistant", content: "Done" }, call: { model } })
            ]),
            TrialSink.layerMemory,
            TraceBodies.layerInline
          )),
          Layer.provideMerge(SecureRandom.layerWebCrypto)
        )

        yield* Effect.gen(function*() {
          const replier = ReplayEnv.Replier.cases.candidate.make({ model })
          const ran = yield* ReplayEnv.run(config, task, recorded, replier, SEQUENTIAL)
          const [request] = yield* (yield* TestModelClient.Recorded).requests
          const [attempt] = yield* (yield* TrialSink.Memory).attempts

          expect(ran.outcome.attempts.map(({ point }) => point)).toEqual(points)
          expect(request?.prompt.messages).toEqual(expected)
          expect(attempt?.trace.nodes?.slice(0, -1).map(({ message }) => message)).toEqual(expected)
          expect(attempt?.trace.task.data.prompt).toEqual(expected.slice(1))
          expect(attempt?.trace.task.data.answer).toEqual(history.at(-1))
        }).pipe(Effect.provide(layer))
      }
    }))

  it.effect("replays a conversation from messages, scores with Scorers.layer(), exports an Episode, and rescores via TraceBodies.layerMemory", () =>
    Effect.gen(function*() {
      const { data, recorded } = ReplayTask.fromMessages({ messages, tools })

      const config = yield* Schema.decodeUnknownEffect(ReplayEnv.Config)({
        id: "replay",
        points: { take: "all" },
        taskset: {
          fromBaseline: {
            rewards: { same_call: { scorer: "match" } },
            judges: { right_answer: { scorer: "equivalence", model: judge, turns: { final: true } } }
          }
        },
        episode: {
          rewards: { replies: { mode: "mean" }, trajectory: { model: judge } },
          metrics: {}
        }
      })

      const task: ReplayTask.Task = { data, config: ReplayEnv.taskConfig(config.taskset) }

      const toolReply: Message.Assistant = {
        role: "assistant",
        tool_calls: [{ id: "cand_1", name: Tool.Name.make("get_order"), arguments: "{\"order_id\": 123}" }]
      }

      const finalReply: Message.Assistant = {
        role: "assistant",
        content: "Your order 123 is on its way."
      }

      const candidateCall: ModelCall.ModelCall = {
        model: candidate,
        finish_reason: "stop",
        usage: { prompt_tokens: 50, completion_tokens: 15 }
      }

      const replayLayer = Scorers.layer().pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            TestModelClient.layerScripted([
              Effect.succeed({ reply: toolReply, call: candidateCall }),
              Effect.succeed({ reply: finalReply, call: candidateCall }),
              verdict("equivalent answer", "yes", 120, 25),
              verdict("both steps hold up", "yes", 200, 30)
            ]),
            TrialSink.layerMemory,
            TraceBodies.layerInline
          )
        ),
        Layer.provideMerge(SecureRandom.layerWebCrypto)
      )

      const first = yield* Effect.gen(function*() {
        const ran = yield* ReplayEnv.run(
          config,
          task,
          recorded,
          ReplayEnv.Replier.cases.candidate.make({ model: candidate }),
          SEQUENTIAL
        )

        const memory = yield* TrialSink.Memory
        const recordedRequests = yield* TestModelClient.Recorded

        return {
          ran,
          attempts: yield* memory.attempts,
          judgeCalls: yield* memory.judgeCalls,
          requests: yield* recordedRequests.requests
        }
      }).pipe(Effect.provide(replayLayer))

      expect(first.ran.failures).toEqual([])
      expect(first.ran.outcome.attempts).toHaveLength(2)
      expect(first.ran.outcome.scores).toEqual({ replies: 1, trajectory: 1 })
      expect(first.ran.outcome.firstDivergence).toBeNull()
      expect(first.attempts).toHaveLength(2)
      expect(first.judgeCalls).toHaveLength(2)
      expect(first.requests.map(({ model }) => model)).toEqual([candidate, candidate, judge, judge])

      const tracesById = new Map<Ids.TraceId, Trace.Trace>(
        first.attempts.map(({ trace }) => [trace.id, trace])
      )

      const callsById = new Map<Ids.JudgeCallId, JudgeCall.JudgeCall>(
        first.judgeCalls.map(({ call, id }) => [id, call])
      )

      const episode = ReplayEnv.toEpisode(
        config,
        task,
        { id: "00000000000000000000000000000001", runId, outcome: first.ran.outcome },
        tracesById,
        callsById,
        candidate
      )

      const encoded = yield* Schema.encodeEffect(Episode.Episode)(episode)
      const roundTripped = yield* Schema.decodeEffect(Episode.Episode)(encoded)

      expect(roundTripped.ok).toBe(true)
      expect(roundTripped.errors).toEqual([])
      expect(roundTripped.run).toEqual({ type: "eval", id: runId })
      expect(roundTripped.traces).toHaveLength(2)
      expect(roundTripped.traces?.[0]?.agent.name).toBe(candidate)
      expect(roundTripped.traces?.[1]?.info?.judge_calls).toHaveLength(2)
      expect(roundTripped.traces?.[1]?.extra_usage).toHaveLength(2)

      const repliesByTrace = new Map<Ids.TraceId, Message.Assistant>(
        first.attempts.map(({ completion, trace }) => [trace.id, completion.reply])
      )

      const savedReplies = first.attempts.map(({ completion, trace }) => ({
        trace: trace.id,
        call: completion.call
      }))

      const rescoreConfig = yield* Schema.decodeUnknownEffect(ReplayEnv.Config)({
        id: "replay",
        points: { take: "all" },
        taskset: {
          criteria: {
            clarity: {
              model: judge,
              turns: { final: true },
              criteria: [{ name: "clear", text: "The reply clearly states the order status." }]
            }
          }
        },
        episode: {
          rewards: { replies: { mode: "all-pass" } },
          metrics: {}
        }
      })

      const rescoreTask: ReplayTask.Task = { data, config: ReplayEnv.taskConfig(rescoreConfig.taskset) }

      const rescoreLayer = Scorers.layer().pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            TestModelClient.layerScripted([
              Effect.succeed({
                reply: {
                  role: "assistant",
                  content: JSON.stringify({ clear: { reason: "states shipping status clearly", verdict: "yes" } })
                },
                call: judgeCallMeta(90, 18)
              })
            ]),
            TrialSink.layerMemory,
            TraceBodies.layerMemory(repliesByTrace)
          )
        ),
        Layer.provideMerge(SecureRandom.layerWebCrypto)
      )

      const rescored = yield* Effect.gen(function*() {
        const ran = yield* ReplayEnv.run(
          rescoreConfig,
          rescoreTask,
          recorded,
          ReplayEnv.Replier.cases.saved.make({ outcome: first.ran.outcome, replies: savedReplies }),
          SEQUENTIAL
        )

        const memory = yield* TrialSink.Memory
        const recordedRequests = yield* TestModelClient.Recorded

        return {
          ran,
          attempts: yield* memory.attempts,
          judgeCalls: yield* memory.judgeCalls,
          requests: yield* recordedRequests.requests
        }
      }).pipe(Effect.provide(rescoreLayer))

      expect(rescored.ran.failures).toEqual([])
      expect(rescored.ran.outcome.attempts).toHaveLength(2)
      expect(rescored.ran.outcome.scores).toEqual({ replies: 1 })
      expect(rescored.ran.outcome.attempts[1]?.scores.metrics[Ids.ScorerName.make("clarity/clear")]).toBe(1)
      expect(rescored.attempts).toHaveLength(0)
      expect(rescored.judgeCalls).toHaveLength(1)
      expect(rescored.requests.map(({ model }) => model)).toEqual([judge])
    }))
})
