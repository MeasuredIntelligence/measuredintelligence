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
  distinctTools: Count,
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

const Warning = Schema.Struct({
  reason: WarningReason,
  groups: Schema.Array(GroupKey)
}).annotate({ identifier: "DatasetWarning" })

export const OverlapReason = Schema.Literals(["source", "canonical", "prompt", "session", "scenario"]).annotate({
  identifier: "DatasetOverlapReason"
})

export type OverlapReason = typeof OverlapReason.Type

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
