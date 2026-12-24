import { Message, ReplayTurn, Wire } from "@measuredintelligence/evals-core/schemas"
import { Option, Result, Schema, Struct } from "effect"
import type * as Example from "../Example/Preparation.ts"
import {
  definition,
  isEmptyTarget,
  OpenAiAssistant,
  OpenAiCall,
  OpenAiFunctionCall,
  parseToolCall,
  selectedTargets,
  ToolDefinition
} from "../internal/chatExport.ts"
import type { Issue, Reasoning, ToolArguments } from "./Schemas.ts"

const FunctionCall = OpenAiFunctionCall.mapFields(Struct.assign({
  arguments: Schema.Union([Schema.String, Schema.JsonObject])
})).annotate({ identifier: "PromptCompletionFunctionCall" })

const Call = OpenAiCall.mapFields(Struct.assign({ function: FunctionCall })).annotate({
  identifier: "PromptCompletionToolCall"
})

const Assistant = OpenAiAssistant.mapFields(Struct.assign({
  tool_calls: Schema.optionalKey(Schema.Array(Call))
})).annotate({ identifier: "PromptCompletionAssistant" })

const [System, User] = Message.Message.members

const PromptMessage = Schema.Union([System, User, Assistant, Message.Tool]).annotate({
  identifier: "PromptCompletionMessage"
})

const Definition = ToolDefinition.annotate({ identifier: "PromptCompletionTool" })

export const PromptCompletionRow = Schema.Struct({
  prompt: Schema.Array(PromptMessage),
  completion: Schema.Tuple([Assistant]),
  tools: Schema.optionalKey(Schema.Array(Definition))
}).annotate({ identifier: "PromptCompletionRow" })

export type PromptCompletionRow = typeof PromptCompletionRow.Type

const toolCall = (
  call: Message.ToolCall,
  index: ReplayTurn.MessageIndex,
  toolArguments: ToolArguments
): Result.Result<typeof Call.Type, Issue> =>
  Result.map(parseToolCall(call, index), ({ id, name, parsed, raw }) => ({
    type: "function",
    id,
    function: { name, arguments: toolArguments === "object" ? parsed : raw }
  }))

const assistantOf = (
  message: Example.Assistant,
  calls: ReadonlyArray<typeof Call.Type>,
  keepReasoning: boolean
): typeof Assistant.Type =>
  Wire.compact<typeof Assistant.Type>({
    role: message.role,
    content: message.content,
    reasoning_content: keepReasoning ? message.reasoning_content : undefined,
    tool_calls: calls.length > 0 ? calls : undefined
  })

export const promptCompletion = (
  example: Example.Example,
  reasoning: Reasoning = "none",
  toolArguments: ToolArguments = "string"
): Result.Result<ReadonlyArray<PromptCompletionRow>, Issue> =>
  Result.gen(function*() {
    const selected = yield* selectedTargets(example)
    const tools = yield* Result.all(example.tools.map(definition))
    const rows: Array<PromptCompletionRow> = []
    const prompt: Array<typeof PromptMessage.Type> = []
    const opening = Option.fromUndefinedOr(example.system_prompt)

    if (Option.isSome(opening)) prompt.push({ role: "system", content: opening.value })

    for (const [position, message] of example.messages.entries()) {
      const index = ReplayTurn.MessageIndex.make(position)

      if (message.role !== "assistant") {
        prompt.push(message)
        continue
      }

      const calls = Option.getOrElse(Option.fromNullishOr(message.tool_calls), () => [])
      const converted = yield* Result.all(calls.map((call) => toolCall(call, index, toolArguments)))

      if (selected.has(index)) {
        if (prompt.length === 0) return yield* Result.fail<Issue>({ reason: "emptyPrompt", index })

        if (isEmptyTarget(message, calls)) return yield* Result.fail<Issue>({ reason: "emptyTarget", index })

        const completion = assistantOf(message, converted, reasoning !== "none")

        rows.push(Wire.compact<PromptCompletionRow>({
          prompt: [...prompt],
          completion: [completion],
          tools: tools.length > 0 ? tools : undefined
        }))

        if (rows.length === selected.size) break
      }

      prompt.push(assistantOf(message, converted, reasoning === "all"))
    }

    return rows
  })
