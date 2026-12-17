import { Schema } from "effect"
import * as ReplayTask from "../../Scoring/ReplayTask.ts"
import * as TaskKey from "../../Trace/TaskKey.ts"
import * as Message from "../../Verifiers/Message.ts"
import * as Tool from "../../Verifiers/Tool.ts"

export const dataOf = (
  { messages, system, tools, workload }: {
    readonly messages: ReadonlyArray<Schema.Json>
    readonly system: string
    readonly tools: ReadonlyArray<Schema.Json>
    readonly workload: string
  }
): ReplayTask.Data => {
  const decoded = Schema.decodeUnknownSync(Schema.Array(Message.Message))([
    { role: "system", content: system },
    ...messages
  ])

  const decodedTools = Schema.decodeUnknownSync(Schema.Array(Tool.Tool))(tools)

  return Schema.decodeUnknownSync(ReplayTask.Data)({
    key: TaskKey.of(Tool.hash(decodedTools), decoded.map(Message.hash)),
    system_prompt: system,
    messages,
    tools,
    group: "local:dummy_session",
    workload
  })
}
