import { ReplayTurn } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { Assistant, VisibleMessage } from "../Example/Preparation.ts"

export const Selection = Schema.Struct({
  ...ReplayTurn.Conversation.fields,
  messages: Schema.Array(VisibleMessage),
  point: ReplayTurn.MessageIndex,
  reply: Assistant
}).annotate({ identifier: "DatasetSelection" })

export type Selection = typeof Selection.Type

export const Answer = Schema.Struct({
  selection: Selection,
  notSent: Schema.optional(Schema.NonEmptyArray(ReplayTurn.NotSent)),
  trialFailed: Schema.Boolean
}).annotate({ identifier: "DatasetReplayAnswer" })

export type Answer = typeof Answer.Type

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const Coverage = Schema.Struct({
  scored: Count,
  skipped: Count,
  missing: Count,
  failed: Count,
  refused: Count,
  inapplicable: Count,
  unknown: Count
}).annotate({ identifier: "DatasetCoverage" })

export type Coverage = typeof Coverage.Type
