import { type ClientRequest, Ids, ReplayEnv, type ReplayTask } from "@measuredintelligence/evals-core"
import { ReplayTasks } from "@measuredintelligence/evals-core/testing"
import { Schema } from "effect"

const WORKLOAD = "wl_local"

const MODEL = "dummy/recorded"

export const decodeConfig = Schema.decodeUnknownSync(ReplayEnv.Config)

export const configAt = (take: Schema.Json, tools: Schema.Json = null) =>
  decodeConfig({ id: "replay", points: { tools, take }, episode: { rewards: {}, metrics: {} }, taskset: {} })

const toolCall = (id: string) => ({ role: "assistant", tool_calls: [{ id, name: "get_order", arguments: "{}" }] })

const tools = [{ type: "function", name: "get_order", description: "Looks up an order.", parameters: {} }]

export const dataOf = (messages: ReadonlyArray<Schema.Json>, system = "You are a support agent.") =>
  ReplayTasks.dataOf({ messages, system, tools, workload: WORKLOAD })

export const conversation = [
  { role: "user", content: "Where's order 123?" },
  toolCall("call_1"),
  { role: "tool", tool_call_id: "call_1", content: "{\"status\":\"shipped\"}" },
  { role: "assistant", content: "It shipped." },
  { role: "user", content: "And order 456?" },
  toolCall("call_2"),
  { role: "tool", tool_call_id: "call_2", content: "{\"status\":\"lost\"}" },
  { role: "assistant", content: "It was lost." }
]

export const recordedOf = (
  data: ReplayTask.Data,
  calls: Readonly<Record<number, Pick<ClientRequest.Completion, "call" | "firstTokenMs">>> = {}
): ReplayTask.Recorded => ({
  model: Ids.ModelId.make(MODEL),
  replies: data.messages.map((reply, index) => {
    const made = calls[index]

    return made === undefined || reply.role !== "assistant" ? null : { reply, ...made }
  })
})
