import { Match, Option, Predicate, Schema } from "effect"
import type * as Message from "../internal/verifiersMessage.ts"
import type * as Tool from "../internal/verifiersTool.ts"

const PREVIEW_CHARS = 200

export const NodeSummary = Schema.Union([
  Schema.Struct({ role: Schema.Literal("user") }),
  Schema.Struct({ role: Schema.Literal("assistant") }),
  Schema.Struct({ role: Schema.Literal("system"), content: Schema.optionalKey(Schema.Literals(["text", "parts"])) }),
  Schema.Struct({ role: Schema.Literal("tool") })
]).annotate({ identifier: "NodeSummary" })

export type NodeSummary = typeof NodeSummary.Type

const textOf = (content: Message.Content): string =>
  Predicate.isString(content) ? content : content.flatMap((part) => part.type === "text" ? [part.text] : []).join(" ")

export const cut = (text: string): string => text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1)}…` : text

export const summaryOf: (message: Message.Message) => NodeSummary = Match.type<Message.Message>().pipe(
  Match.discriminatorsExhaustive("role")({
    user: (): NodeSummary => ({ role: "user" }),
    assistant: (): NodeSummary => ({ role: "assistant" }),
    system: ({ content }): NodeSummary => ({ role: "system", content: Predicate.isString(content) ? "text" : "parts" }),
    tool: (): NodeSummary => ({ role: "tool" })
  })
)

export const previewOf: (message: Message.Message) => Option.Option<string> = Match.type<Message.Message>().pipe(
  Match.discriminatorsExhaustive("role")({
    user: ({ content }) => Option.liftPredicate(cut(textOf(content)), (text: string) => text !== ""),
    assistant: () => Option.none(),
    system: () => Option.none(),
    tool: () => Option.none()
  })
)

const calledOf: (message: Message.Message) => ReadonlyArray<Tool.Name> = Match.type<Message.Message>().pipe(
  Match.discriminatorsExhaustive("role")({
    user: () => [],
    assistant: ({ tool_calls }) => (tool_calls ?? []).map(({ name }) => name),
    system: () => [],
    tool: () => []
  })
)

export interface Summarized {
  readonly summary: NodeSummary
  readonly preview: Option.Option<string>
  readonly called: ReadonlyArray<Tool.Name>
}

export const summarized = (message: Message.Message): Summarized => ({
  summary: summaryOf(message),
  preview: previewOf(message),
  called: calledOf(message)
})
