import { ReplayTurn } from "@measuredintelligence/evals-core/schemas"
import { Schema, Struct } from "effect"
import { PromptId } from "../Ids.ts"

export const maxLength = 1_500_000

export const Text = ReplayTurn.PromptText

export type Text = ReplayTurn.PromptText

export const Prompt = Schema.Struct({ id: PromptId, text: Text }).annotate({ identifier: "Prompt" })

export type Prompt = typeof Prompt.Type

export const PutInput = Prompt.mapFields(Struct.pick(["text"])).annotate({ identifier: "PutPrompt" })

export const Put = Prompt.mapFields(Struct.pick(["id"])).annotate({ identifier: "PutPromptResult" })

export type Put = typeof Put.Type

export class NotFound extends Schema.TaggedError<NotFound>()("PromptNotFound", {
  prompt: PromptId
}, { httpApiStatus: 404 }) {}

export class TooLong extends Schema.TaggedError<TooLong>()("PromptTooLong", {
  length: Schema.Int,
  ceiling: Schema.Int
}, { httpApiStatus: 400 }) {}

export class Conflict extends Schema.TaggedError<Conflict>()("PromptConflict", {
  prompt: PromptId
}, { httpApiStatus: 409 }) {}

export const short = (id: PromptId): string => `${id.slice(0, 11)}…`
