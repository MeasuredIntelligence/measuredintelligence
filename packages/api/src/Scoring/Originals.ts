import { Schema } from "effect"
import { PromptId } from "../Ids.ts"
import * as Paging from "../Paging.ts"

export const Original = Schema.Struct({
  id: PromptId,
  traces: Schema.Int,
  opening: Schema.String,
  parts: Schema.optional(Schema.Int)
}).annotate({ identifier: "PromptOriginal" })

export type Original = typeof Original.Type

export const InTaskset = Schema.Struct({ originals: Schema.Array(Original), none: Schema.Int }).annotate({
  identifier: "TasksetPrompts"
})

export type InTaskset = typeof InTaskset.Type

export class NotText extends Schema.TaggedError<NotText>()("PromptNotText", {
  prompt: PromptId,
  reason: Schema.Literals(["parts", "invalid"])
}, { httpApiStatus: 422 }) {}

export const Page = Paging.pageWith("TasksetPromptPage", Original, PromptId, { none: Schema.Int })

export type Page = typeof Page.Type

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("PromptCursorNotFound", {
  cursor: PromptId
}, { httpApiStatus: 404 }) {}
