import * as ChatCompletions from "@measuredintelligence/evals-core/Inference/ChatCompletions"
import { Message, type ReplayTurn, Tool, Wire } from "@measuredintelligence/evals-core/schemas"
import { Array as Arr, Option, Predicate, Result, Schema } from "effect"
import type * as Example from "../Example/Preparation.ts"
import type { Issue } from "../Export/Schemas.ts"

export const OpenAiFunctionCall = Schema.Struct({
  name: Tool.Name,
  arguments: Schema.String
}).annotate({ identifier: "OpenAiFunctionCall" })

export const OpenAiCall = Schema.Struct({
  id: Message.ToolCall.fields.id,
  type: Schema.Literal("function"),
  function: OpenAiFunctionCall
}).annotate({ identifier: "OpenAiToolCall" })

export const OpenAiAssistant = Message.Assistant.mapFields(({ role, content, reasoning_content }) => ({
  role,
  content,
  reasoning_content,
  tool_calls: Schema.optionalKey(Schema.Array(OpenAiCall))
})).annotate({ identifier: "OpenAiAssistant" })

export const ToolDefinition = Schema.Struct({
  type: Schema.Literal("function"),
  function: Tool.Tool
})

export const definition = (
  { type = "function", namespace, ...fields }: Tool.Tool
): Result.Result<typeof ToolDefinition.Type, Issue> =>
  type === "function" && Predicate.isNullish(namespace) && fields.name.trim() !== ""
    ? Result.succeed({ type, function: fields })
    : Result.fail({ reason: "unsupportedTool" })

export const parseToolCall = (
  call: Message.ToolCall,
  index: ReplayTurn.MessageIndex
): Result.Result<
  {
    readonly id: Message.ToolCall["id"]
    readonly name: Tool.Name
    readonly raw: string
    readonly parsed: Schema.JsonObject
  },
  Issue
> => {
  if (call.type === "custom" || !Predicate.isNullish(call.namespace) || call.name.trim() === "") {
    return Result.fail({ reason: "unsupportedTool", index })
  }

  const args = ChatCompletions.decodeArguments(ChatCompletions.Arguments.make(call.arguments), "exact")

  if (call.arguments === "" || Result.isFailure(args) || !Wire.isJsonObject(args.success)) {
    return Result.fail({ reason: "invalidArguments", index })
  }

  return Result.succeed({ id: call.id, name: call.name, raw: call.arguments, parsed: args.success })
}

export const selectedTargets = (
  example: Example.Example
): Result.Result<ReadonlySet<ReplayTurn.MessageIndex>, Issue> => {
  const selected = new Set<ReplayTurn.MessageIndex>()

  for (const index of example.train) {
    const target = Arr.get(example.messages, index)

    if (Option.isNone(target)) return Result.fail({ reason: "missingTarget", index })

    if (target.value.role !== "assistant") return Result.fail({ reason: "notAssistant", index })

    if (selected.has(index)) return Result.fail({ reason: "duplicateTarget", index })

    selected.add(index)
  }

  return Result.succeed(selected)
}

export const isEmptyTarget = (message: Example.Assistant, calls: ReadonlyArray<Message.ToolCall>): boolean =>
  calls.length === 0 && !Option.exists(Option.fromNullishOr(message.content), (value) => value.trim() !== "")
