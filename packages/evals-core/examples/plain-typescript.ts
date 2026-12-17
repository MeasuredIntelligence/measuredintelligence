import {
  Ids,
  type Message,
  ModelClient,
  ReplayEnv,
  ReplayTask,
  Scorers,
  Tool,
  TraceBodies,
  TrialSink
} from "@measuredintelligence/evals-core"
import { Effect, Layer, Option, Redacted, Schema } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"

const PATH_BYTES = Ids.Bytes.make(1_000_000)

const tools: ReadonlyArray<Tool.Tool> = [
  {
    name: Tool.Name.make("get_order"),
    description: "Looks up an order by id.",
    parameters: {
      type: "object",
      properties: { order_id: { type: "number" } },
      required: ["order_id"]
    }
  }
]

const conversation: ReadonlyArray<Message.Message> = [
  { role: "system", content: "You are a concise support agent." },
  { role: "user", content: "Where is order 123?" },
  {
    role: "assistant",
    tool_calls: [{ id: "call_1", name: Tool.Name.make("get_order"), arguments: "{\"order_id\":123}" }]
  },
  { role: "tool", tool_call_id: "call_1", content: "{\"status\":\"shipped\",\"eta\":\"tomorrow\"}" },
  { role: "assistant", content: "Order 123 has shipped and is expected to arrive tomorrow." }
]

const decodeConfig = Schema.decodeSync(ReplayEnv.Config)

export interface PlainReplayOptions {
  readonly candidate: Ids.ModelId
  readonly judge: Ids.ModelId
  readonly modelClient: Layer.Layer<ModelClient.ModelClient>
}

export async function runPlainReplay({ candidate, judge, modelClient }: PlainReplayOptions) {
  const { data, recorded } = ReplayTask.fromMessages({ messages: conversation, tools })

  const config = decodeConfig({
    id: "replay",
    points: { take: "all" },
    taskset: {
      fromBaseline: {
        rewards: { same_call: { scorer: "match" } },
        judges: { right_answer: { scorer: "equivalence", model: judge, turns: { final: true } } }
      }
    },
    episode: {
      rewards: { replies: { mode: "mean" } },
      metrics: {}
    }
  })

  const task: ReplayTask.Task = { data, config: ReplayEnv.taskConfig(config.taskset) }

  const runtimeLayer = Scorers.layer().pipe(
    Layer.provideMerge(Layer.mergeAll(modelClient, TrialSink.layerMemory, TraceBodies.layerInline)),
    Layer.provideMerge(SecureRandom.layerWebCrypto)
  )

  const ran = await Effect.runPromise(
    ReplayEnv.run(
      config,
      task,
      recorded,
      ReplayEnv.Replier.cases.candidate.make({ model: candidate }),
      PATH_BYTES
    ).pipe(Effect.provide(runtimeLayer))
  )

  return {
    candidate,
    attempts: ran.outcome.attempts.length,
    scores: ran.outcome.scores,
    firstDivergence: ran.outcome.firstDivergence,
    failures: ran.failures.length
  }
}

async function main() {
  const apiKey = Option.fromUndefinedOr(process.env["MEASURED_API_KEY"])

  if (Option.isNone(apiKey)) {
    throw new Error("Set MEASURED_API_KEY before running this example.")
  }

  const candidate = Ids.ModelId.make(process.env["CANDIDATE_MODEL"] ?? "openai/gpt-4o-mini")
  const judge = Ids.ModelId.make(process.env["JUDGE_MODEL"] ?? "openai/gpt-4o-mini")

  const modelClient = ModelClient.layerMeasured({
    apiKey: Redacted.make(apiKey.value),
    baseUrl: process.env["MEASURED_GATEWAY_URL"]
  }).pipe(Layer.provide(FetchHttpClient.layer))

  const summary = await runPlainReplay({ candidate, judge, modelClient })

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
}

if (import.meta.main) {
  await main()
}
