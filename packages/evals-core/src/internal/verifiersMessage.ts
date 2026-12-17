/**
 * Mirror of verifiers' typed chat messages (`verifiers/v1/types.py:10-97`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { Schema } from "effect"
import { Name as ToolName } from "./verifiersTool.ts"

const TextContentPart = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String
}).annotate({ identifier: "TextContentPart" })

const ImageUrlSource = Schema.Struct({
  url: Schema.String
}).annotate({ identifier: "ImageUrlSource" })

const ImageUrlContentPart = Schema.Struct({
  type: Schema.Literal("image_url"),
  image_url: ImageUrlSource
}).annotate({ identifier: "ImageUrlContentPart" })

export type ImageUrlContentPart = typeof ImageUrlContentPart.Type

export const ContentPart = Schema.Union([TextContentPart, ImageUrlContentPart]).annotate({
  identifier: "ContentPart"
})

export type ContentPart = typeof ContentPart.Type

export const Content = Schema.Union([Schema.String, Schema.Array(ContentPart)]).annotate({
  identifier: "MessageContent"
})

export type Content = typeof Content.Type

const System = Schema.Struct({
  role: Schema.Literal("system"),
  content: Content
}).annotate({ identifier: "SystemMessage" })

const User = Schema.Struct({
  role: Schema.Literal("user"),
  content: Content
}).annotate({ identifier: "UserMessage" })

export const ToolCall = Schema.Struct({
  id: Schema.String,
  type: Schema.optionalKey(Schema.Literals(["function", "custom"])),
  name: ToolName,
  namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
  arguments: Schema.String
}).annotate({ identifier: "ToolCall" })

export type ToolCall = typeof ToolCall.Type

export const Assistant = Schema.Struct({
  role: Schema.Literal("assistant"),
  content: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reasoning_content: Schema.optionalKey(Schema.NullOr(Schema.String)),
  tool_calls: Schema.optionalKey(Schema.NullOr(Schema.Array(ToolCall))),
  provider_state: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Record(Schema.String, Schema.Json))))
}).annotate({ identifier: "AssistantMessage" })

export type Assistant = typeof Assistant.Type

export const Tool = Schema.Struct({
  role: Schema.Literal("tool"),
  tool_call_id: Schema.String,
  content: Content,
  name: Schema.optionalKey(Schema.NullOr(ToolName))
}).annotate({ identifier: "ToolMessage" })

export type Tool = typeof Tool.Type

export const Message = Schema.Union([System, User, Assistant, Tool]).annotate({ identifier: "Message" })

export type Message = typeof Message.Type

export const Role = Schema.Literals(["system", "user", "assistant", "tool"]).annotate({ identifier: "MessageRole" })

export type Role = typeof Role.Type
