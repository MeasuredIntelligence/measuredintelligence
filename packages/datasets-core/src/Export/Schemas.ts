import { ReplayTurn } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"

export const Reasoning = Schema.Literals(["none", "target", "all"]).annotate({
  identifier: "DatasetExportReasoning"
})

export type Reasoning = typeof Reasoning.Type

export const ToolArguments = Schema.Literals(["string", "object"]).annotate({
  identifier: "DatasetExportToolArguments"
})

export type ToolArguments = typeof ToolArguments.Type

const IssueReason = Schema.Literals([
  "unsupportedTool",
  "invalidArguments",
  "emptyPrompt",
  "missingTarget",
  "notAssistant",
  "duplicateTarget",
  "emptyTarget"
])

export const Issue = Schema.Struct({
  reason: IssueReason,
  index: Schema.optional(ReplayTurn.MessageIndex)
}).annotate({ identifier: "DatasetExportIssue" })

export type Issue = typeof Issue.Type
