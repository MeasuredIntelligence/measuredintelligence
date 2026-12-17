/**
 * Verifiers' `message_hash` (`verifiers/v1/graph.py:229-316`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { Option, Predicate, Schema } from "effect"
import { MessageHash } from "../Ids.ts"
import * as Digest from "../internal/digest.ts"
import * as PythonJson from "../internal/pythonJson.ts"
import type { Assistant, Content, Message, Role } from "../internal/verifiersMessage.ts"

export * from "../internal/verifiersMessage.ts"

const CLASS_NAMES: Record<Role, string> = {
  system: "SystemMessage",
  user: "UserMessage",
  assistant: "AssistantMessage",
  tool: "ToolMessage"
}

const PROVIDER_STATE_FIELDS = ["encrypted_content", "signature", "data", "phase"] as const

export const canonicalArguments = (text: string): string => {
  return Option.match(PythonJson.loads(text), {
    onNone: () => text,
    onSome: (parsed) => PythonJson.dumps(parsed, PythonJson.COMPACT_SEPARATORS)
  })
}

const contentFields = (content: Content | null): Array<string> =>
  Predicate.isString(content) || content === null
    ? ["content_text", content || ""]
    : [
      "content_parts",
      ...content.flatMap((part) => [part.type, part.type === "text" ? part.text : part.image_url.url])
    ]

const isTextPart = Schema.is(Schema.Struct({ type: Schema.Literals(["input_text", "output_text"]) }))

const providerStateFields = (message: Assistant): Array<string> =>
  (message.provider_state ?? []).flatMap((item): Array<string> => {
    const kind = PythonJson.truthy(item["type"]) ? String(item["type"]) : item["role"] === "assistant" ? "message" : ""
    const hashed: Record<string, Schema.Json> = {}

    for (const field of PROVIDER_STATE_FIELDS) {
      const value = item[field]

      if (value !== undefined && value !== null) hashed[field] = value
    }

    const content = item["content"]

    if (kind === "message" && Array.isArray(content)) {
      const unparsed = content.filter((part) => !isTextPart(part))

      if (unparsed.length > 0) hashed["content"] = unparsed
    }

    const represented = kind === "message" || kind === "reasoning" ||
      ((kind === "function_call" || kind === "custom_tool_call") &&
        (message.tool_calls ?? []).some((call) => call.id === item["call_id"]))

    if (represented && Object.keys(hashed).length === 0) return []
    const state = represented ? hashed : item

    return ["provider_state", kind, PythonJson.dumps(PythonJson.fromJson(state))]
  })

export const hash = (message: Message): MessageHash => {
  const fields: Array<string> = [CLASS_NAMES[message.role], ...contentFields(message.content ?? null)]

  if (message.role === "assistant") {
    if (message.reasoning_content !== undefined && message.reasoning_content !== null) {
      fields.push("reasoning_content", message.reasoning_content)
    }

    fields.push(...providerStateFields(message))

    for (const call of message.tool_calls ?? []) {
      const type = call.type ?? "function"
      fields.push(
        "tool_call",
        type,
        call.id,
        call.name,
        call.namespace || "",
        type === "custom" ? call.arguments : canonicalArguments(call.arguments)
      )
    }
  } else if (message.role === "tool") {
    fields.push("tool_call_id", message.tool_call_id)
  }

  return MessageHash.make(Digest.ofFields(fields))
}
