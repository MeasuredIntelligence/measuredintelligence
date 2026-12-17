import { NodeRuntime } from "@effect/platform-node"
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
import { Config, Console, Effect, Layer, Option, Schema } from "effect"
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

const localReplayLayer = Scorers.layer().pipe(
  Layer.provideMerge(Layer.mergeAll(TrialSink.layerMemory, TraceBodies.layerInline)),
  Layer.provideMerge(SecureRandom.layerWebCrypto)
)

export const runReplay = Effect.fn("examples.measuredReplay")(
  function*(candidate: Ids.ModelId, judge: Ids.ModelId) {
    const { data, recorded } = ReplayTask.fromMessages({ messages: conversation, tools })

    const config = yield* Schema.decodeEffect(ReplayEnv.Config)({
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

    const ran = yield* ReplayEnv.run(
      config,
      task,
      recorded,
      ReplayEnv.Replier.cases.candidate.make({ model: candidate }),
      PATH_BYTES
    )

    const memory = yield* TrialSink.Memory

    return {
      ran,
      attempts: yield* memory.attempts,
      judgeCalls: yield* memory.judgeCalls
    }
  },
  Effect.provide(localReplayLayer)
)

const main = Effect.gen(function*() {
  const apiKey = yield* Config.Redacted("MEASURED_API_KEY")
  const gatewayUrl = yield* Config.option(Config.String("MEASURED_GATEWAY_URL"))

  const candidate = yield* Config.schema(Ids.ModelId, "CANDIDATE_MODEL").pipe(
    Config.withDefault(Ids.ModelId.make("openai/gpt-4o-mini"))
  )

  const judge = yield* Config.schema(Ids.ModelId, "JUDGE_MODEL").pipe(
    Config.withDefault(Ids.ModelId.make("openai/gpt-4o-mini"))
  )

  const clientLayer = ModelClient.layerMeasured({
    apiKey,
    baseUrl: Option.getOrUndefined(gatewayUrl)
  }).pipe(Layer.provide(FetchHttpClient.layer))

  const { attempts, judgeCalls, ran } = yield* runReplay(candidate, judge).pipe(Effect.provide(clientLayer))

  yield* Console.log(
    JSON.stringify(
      {
        candidate,
        attempts: attempts.length,
        judgeCalls: judgeCalls.length,
        scores: ran.outcome.scores,
        firstDivergence: ran.outcome.firstDivergence,
        failures: ran.failures.length
      },
      null,
      2
    )
  )
})

if (import.meta.main) {
  main.pipe(NodeRuntime.runMain)
}
