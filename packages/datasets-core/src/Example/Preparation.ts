import { Ids, Labels, Message, ReplayTurn, Tool } from "@measuredintelligence/evals-core/schemas"
import { Schema, Struct } from "effect"

export const Group = Schema.NonEmptyString.pipe(Schema.brand("DatasetGroup")).annotate({ identifier: "DatasetGroup" })

export type Group = typeof Group.Type

export const Split = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,31}$/)).pipe(
  Schema.brand("DatasetSplit")
).annotate({ identifier: "DatasetSplit" })

export type Split = typeof Split.Type

export const TRAIN = Split.make("train")

export const VAL = Split.make("val")

export const Weight = Schema.Finite.check(Schema.isGreaterThan(0)).pipe(Schema.brand("DatasetWeight")).annotate({
  identifier: "DatasetWeight"
})

export type Weight = typeof Weight.Type

const Note = Schema.String.pipe(Schema.brand("DatasetNote")).annotate({ identifier: "DatasetNote" })

const [System, User] = Message.Message.members

export const Assistant = Message.Assistant.mapFields(Struct.omit(["provider_state"])).annotate({
  identifier: "DatasetAssistant"
})

export type Assistant = typeof Assistant.Type

export const VisibleMessage = Schema.Union([System, User, Assistant, Message.Tool]).annotate({
  identifier: "DatasetMessage"
})

export type VisibleMessage = typeof VisibleMessage.Type

const Train = Schema.Array(ReplayTurn.MessageIndex)

export const Input = ReplayTurn.Conversation.mapFields((fields) => ({
  ...fields,
  messages: Schema.Array(VisibleMessage),
  tools: Schema.optional(fields.tools),
  train: Schema.optional(Train),
  labels: Schema.optional(Labels.Labels),
  note: Schema.optional(Note),
  group: Schema.optional(Group),
  split: Schema.optional(Split),
  weight: Schema.optional(Weight),
  source: Schema.optional(Schema.Json)
})).annotate({ identifier: "DatasetExampleInput" })

export type Input = typeof Input.Type

export const Example = Input.mapFields(Struct.assign({
  tools: ReplayTurn.Conversation.fields.tools,
  train: Schema.NonEmptyArray(ReplayTurn.MessageIndex).check(Schema.isUnique())
})).annotate({ identifier: "DatasetExample" })

export type Example = typeof Example.Type

const Replacement = Schema.Struct({
  content: Schema.optional(Schema.NullOr(Message.Content)),
  reasoning_content: Assistant.fields.reasoning_content,
  tool_calls: Assistant.fields.tool_calls,
  tool_call_id: Schema.optional(Message.Tool.fields.tool_call_id),
  name: Message.Tool.fields.name
}).check(Schema.isMinProperties(1)).annotate({ identifier: "DatasetMessageReplacement" })

const Replacements = Schema.Record(Schema.String, Replacement).check(
  Schema.makeFilter((changes) =>
    Object.keys(changes).every((key) => /^(0|[1-9]\d*)$/.test(key) && Number.isSafeInteger(Number(key)))
  )
)

export const Patch = Input.mapFields((fields) => ({
  ...Struct.omit(fields, ["messages", "source"]),
  replace: Schema.optional(Replacements)
})).annotate({ identifier: "DatasetExamplePatch" })

export type Patch = typeof Patch.Type

export const Edit = Schema.TaggedUnion({
  Replace: { input: Input },
  Patch: { patch: Patch }
}).annotate({ identifier: "DatasetExampleEdit" })

export type Edit = typeof Edit.Type

export const IssueReason = Schema.Literals([
  "invalidPatch",
  "noTarget",
  "missingTarget",
  "notAssistant",
  "duplicateTarget",
  "emptyTarget",
  "failedTarget",
  "unfinishedTarget",
  "invalidArguments",
  "orphanResult",
  "splitConflict"
])

export const Issue = Schema.Struct({
  reason: IssueReason,
  index: Schema.optional(ReplayTurn.MessageIndex)
}).annotate({ identifier: "DatasetExampleIssue" })

export type Issue = typeof Issue.Type

export const Recorded = ReplayTurn.RecordedCall.mapFields(Struct.assign({
  index: ReplayTurn.MessageIndex
})).annotate({ identifier: "DatasetRecordedCall" })

export type Recorded = typeof Recorded.Type

export const Target = Schema.Struct({
  index: ReplayTurn.MessageIndex,
  hash: Ids.CompletionPointKey,
  bytes: Ids.Bytes,
  called: Schema.Array(Tool.Name),
  edited: Schema.Boolean
}).annotate({ identifier: "DatasetTarget" })

export type Target = typeof Target.Type

export const ToolIssue = Schema.Literals(["undeclaredTool", "argumentsOffSchema", "uncheckedSchema"])
  .annotate({ identifier: "DatasetToolIssue" })

export type ToolIssue = typeof ToolIssue.Type

export const LabelHash = Ids.Hex128.pipe(Schema.brand("DatasetLabelHash")).annotate({ identifier: "DatasetLabelHash" })

export type LabelHash = typeof LabelHash.Type

export const Analysis = Schema.Struct({
  firstNonSystem: Schema.optional(Ids.MessageHash),
  system: Ids.TaskKey,
  systems: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("DatasetSystemCount")),
  labels: Schema.Array(LabelHash),
  issues: Schema.Array(ToolIssue)
}).annotate({ identifier: "DatasetExampleAnalysis" })

export type Analysis = typeof Analysis.Type

export const Facts = Schema.Struct({
  analysis: Analysis,
  targets: Schema.NonEmptyArray(Target),
  bytes: Ids.Bytes,
  tools: Ids.ToolsHash,
  prefixes: Schema.Array(Ids.TaskKey)
}).annotate({ identifier: "DatasetExampleFacts" })

export type Facts = typeof Facts.Type

export const Prepared = Schema.Struct({
  example: Example,
  facts: Facts
}).annotate({ identifier: "DatasetPreparedExample" })

export type Prepared = typeof Prepared.Type
