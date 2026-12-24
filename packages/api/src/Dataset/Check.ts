import { Example } from "@measuredintelligence/datasets-core/schemas"
import { Schema } from "effect"
import { Hex128, TasksetAddress } from "../Ids.ts"

export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const GroupKey = Hex128.pipe(Schema.brand("DatasetGroupKey")).annotate({ identifier: "DatasetGroupKey" })

export type GroupKey = typeof GroupKey.Type

export const OriginKind = Schema.Literals(["replay", "trace", "offline", "file"]).annotate({
  identifier: "DatasetOriginKind"
})

export type OriginKind = typeof OriginKind.Type

export const Composition = Schema.Struct({
  examples: Count,
  targets: Count,
  bytes: Count,
  groups: Count,
  distinctTools: Count.annotateKey({
    description: "Distinct tool names called across supervised targets in this split."
  }),
  distinctLabels: Count,
  edited: Count,
  unlabeled: Count,
  origins: Schema.Record(OriginKind, Count)
}).annotate({ identifier: "DatasetSplitComposition" })

export type Composition = typeof Composition.Type

export const WarningReason = Schema.Literals([
  "mixedSystem",
  "multipleSystems",
  ...Example.ToolIssue.literals,
  "missingLabels",
  "longExample",
  "editedTarget",
  "unknownSource",
  "limitedVariety"
]).annotate({ identifier: "DatasetWarningReason" })

export type WarningReason = typeof WarningReason.Type

export const warningDescriptions: Record<WarningReason, string> = {
  mixedSystem: "Examples in the same split use more than one system prompt.",
  multipleSystems: "One or more examples include multiple system messages.",
  undeclaredTool: "An assistant turn calls a tool not declared in the example's tools list.",
  argumentsOffSchema: "Tool call arguments do not match the declared tool parameter schema.",
  uncheckedSchema: "A declared tool parameter schema could not be compiled for validation.",
  missingLabels: "One or more examples have no labels.",
  longExample: "One or more examples exceed the long-example token threshold (~16k tokens).",
  editedTarget: "One or more trained assistant turns were manually edited.",
  unknownSource: "One or more examples came from files without a verified workspace trace source.",
  limitedVariety: "A split has very few distinct groups or heavy repetition within groups."
}

const Warning = Schema.Struct({
  reason: WarningReason,
  groups: Schema.Array(GroupKey)
}).annotate({ identifier: "DatasetWarning" })

export const OverlapReason = Schema.Literals(["source", "canonical", "prompt", "session", "scenario"]).annotate({
  identifier: "DatasetOverlapReason"
})

export type OverlapReason = typeof OverlapReason.Type

export const overlapDescriptions: Record<OverlapReason, string> = {
  source: "same source trace",
  canonical: "same canonical eval trace",
  prompt: "shared prompt prefix",
  session: "same session",
  scenario: "same scenario"
}

export const OverlapGroup = Schema.Struct({
  group: GroupKey,
  reasons: Schema.NonEmptyArray(OverlapReason)
}).annotate({ identifier: "DatasetOverlapGroup" })

export type OverlapGroup = typeof OverlapGroup.Type

export const Overlap = Schema.Struct({
  taskset: TasksetAddress,
  protected: Schema.Boolean,
  groups: Schema.Array(OverlapGroup)
}).annotate({ identifier: "DatasetOverlap" })

export type Overlap = typeof Overlap.Type

export const CheckReport = Schema.Struct({
  splits: Schema.Record(Example.Split, Composition),
  warnings: Schema.Array(Warning),
  overlap: Schema.Array(Overlap),
  unknownSources: Count
}).annotate({ identifier: "DatasetCheckReport" })

export type CheckReport = typeof CheckReport.Type
