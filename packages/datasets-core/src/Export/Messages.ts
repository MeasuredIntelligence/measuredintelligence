import { Message, ReplayTurn, Wire } from "@measuredintelligence/evals-core/schemas"
import { Option, Result, Schema } from "effect"
import type * as Example from "../Example/Preparation.ts"
import {
  definition,
  isEmptyTarget,
  OpenAiAssistant as Assistant,
  type OpenAiCall,
  parseToolCall,
  selectedTargets,
  ToolDefinition
} from "../internal/chatExport.ts"
import type { Issue, Reasoning } from "./Schemas.ts"

const [System, User] = Message.Message.members

const ChatMessage = Schema.Union([System, User, Assistant, Message.Tool]).annotate({
  identifier: "OpenAiChatMessage"
})

const Definition = ToolDefinition.annotate({ identifier: "OpenAiTool" })

export const MessagesRow = Schema.Struct({
  messages: Schema.Array(ChatMessage),
  tools: Schema.optionalKey(Schema.Array(Definition))
}).annotate({ identifier: "OpenAiMessagesRow" })

export type MessagesRow = typeof MessagesRow.Type

const toolCall = (
  call: Message.ToolCall,
  index: ReplayTurn.MessageIndex
): Result.Result<typeof OpenAiCall.Type, Issue> =>
  Result.map(parseToolCall(call, index), ({ id, name, raw }) => ({
    type: "function",
    id,
    function: { name, arguments: raw }
  }))

export const messages = (
  example: Example.Example,
  reasoning: Reasoning = "none"
): Result.Result<MessagesRow, Issue> =>
  Result.gen(function*() {
    const selected = yield* selectedTargets(example)
    const tools = yield* Result.all(example.tools.map(definition))
    const converted: Array<typeof ChatMessage.Type> = []
    const opening = Option.fromUndefinedOr(example.system_prompt)

    if (Option.isSome(opening)) converted.push({ role: "system", content: opening.value })

    for (const [position, message] of example.messages.entries()) {
      const index = ReplayTurn.MessageIndex.make(position)

      if (message.role !== "assistant") {
        converted.push(message)
        continue
      }

      const calls = Option.getOrElse(Option.fromNullishOr(message.tool_calls), () => [])
      const toolCalls = yield* Result.all(calls.map((call) => toolCall(call, index)))
      const isTarget = selected.has(index)

      if (isTarget && isEmptyTarget(message, calls)) {
        return yield* Result.fail<Issue>({ reason: "emptyTarget", index })
      }

      const keepReasoning = reasoning === "all" || (reasoning === "target" && isTarget)

      converted.push(Wire.compact<typeof Assistant.Type>({
        role: message.role,
        content: message.content,
        reasoning_content: keepReasoning ? message.reasoning_content : undefined,
        tool_calls: toolCalls.length > 0 ? toolCalls : undefined
      }))
    }

    return Wire.compact<MessagesRow>({
      messages: converted,
      tools: tools.length > 0 ? tools : undefined
    })
  })
