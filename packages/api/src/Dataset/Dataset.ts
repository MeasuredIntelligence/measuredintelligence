import { Example, Replay } from "@measuredintelligence/datasets-core/schemas"
import { ReplayTurn, Score, Time } from "@measuredintelligence/evals-core/schemas"
import { Schema, SchemaTransformation, Struct } from "effect"
import {
  Actor,
  DatasetAddress,
  DatasetName,
  DatasetVersion,
  Hex128,
  NodeId,
  RunId,
  ScorerName,
  TaskKey,
  TasksetAddress,
  WorkloadName
} from "../Ids.ts"
import * as Paging from "../Paging.ts"
import * as OfflineRun from "../Scoring/OfflineRun.ts"
import * as Run from "../Scoring/Run.ts"
import * as Trials from "../Scoring/Trials.ts"
import * as Retention from "../Trace/Retention.ts"
import * as TraceReading from "../Trace/TraceReading.ts"
import * as TraceRecording from "../Trace/TraceRecording.ts"
import * as Check from "./Check.ts"

export { Example }

export { Check }

const IMPORT_BATCH = 50

export const Id = Schema.String.check(Schema.isUUID(4)).pipe(Schema.brand("DatasetId")).annotate({
  identifier: "DatasetId"
})

export type Id = typeof Id.Type

export const ExampleId = Schema.String.check(Schema.isUUID(4)).pipe(Schema.brand("DatasetExampleId")).annotate({
  identifier: "DatasetExampleId"
})

export type ExampleId = typeof ExampleId.Type

export const RevisionId = Schema.String.check(Schema.isUUID(4)).pipe(Schema.brand("DatasetRevisionId")).annotate({
  identifier: "DatasetRevisionId"
})

export type RevisionId = typeof RevisionId.Type

export const Version = DatasetVersion

export type Version = DatasetVersion

export const VersionParam = Schema.String.check(Schema.isPattern(/^[1-9][0-9]*$/u)).pipe(
  Schema.decodeTo(Version, SchemaTransformation.numberFromString)
).annotate({ identifier: "DatasetVersionParam" })

export const Digest = Hex128.pipe(Schema.brand("DatasetDigest")).annotate({ identifier: "DatasetDigest" })

export type Digest = typeof Digest.Type

export const Dataset = Schema.Struct({
  id: Id,
  workload: WorkloadName,
  name: DatasetName,
  createdAt: Time.EpochMillis,
  createdBy: Actor,
  lastErasure: Schema.optional(Retention.Change)
}).annotate({ identifier: "Dataset" })

export type Dataset = typeof Dataset.Type

const SplitCounts = Schema.Record(Example.Split, Check.Count)

export const Summary = Schema.Struct({
  dataset: Dataset,
  splits: SplitCounts,
  latestVersion: Schema.optional(Version)
}).annotate({ identifier: "DatasetSummary" })

export type Summary = typeof Summary.Type

export const CreateInput = Schema.Struct({
  name: DatasetName
}).annotate({ identifier: "CreateDataset" })

export type CreateInput = typeof CreateInput.Type

export const Query = Schema.Struct({
  workload: Schema.optional(WorkloadName),
  cursor: Schema.optional(Id)
}).annotate({ identifier: "DatasetQuery" })

export type Query = typeof Query.Type

export const Page = Paging.page("DatasetPage", Dataset, Id)

export type Page = typeof Page.Type

export const Origin = Schema.TaggedUnion({
  Replay: {
    run: RunId,
    trial: Trials.Id,
    branch: TraceReading.Ref,
    point: ReplayTurn.MessageIndex,
    subject: Trials.StoredSubject,
    reply: Run.ReplyRef
  },
  Trace: {
    branch: TraceReading.Ref,
    nodes: Schema.NonEmptyArray(NodeId)
  },
  Offline: {
    run: RunId,
    trial: Trials.Id,
    branch: TraceReading.Ref,
    revision: TaskKey,
    ...Trials.Repeat.fields,
    nodes: Schema.NonEmptyArray(NodeId)
  },
  File: {}
}).annotate({ identifier: "DatasetOrigin" })

export type Origin = typeof Origin.Type

const RejectionReason = Schema.Literals([
  ...Example.IssueReason.literals,
  "invalidInput",
  "sourceUnavailable",
  "targetConflict",
  "resentTarget"
]).annotate({ identifier: "DatasetRejectionReason" })

export const Rejection = Example.Issue.mapFields(Struct.assign({
  reason: RejectionReason
})).annotate({ identifier: "DatasetRejection" })

export type Rejection = typeof Rejection.Type

export const rejectionDescriptions: Record<Rejection["reason"], string> = {
  invalidPatch: "Patch could not be applied cleanly to the target example.",
  noTarget: "No assistant turns were selected for training.",
  missingTarget: "A selected training index is out of range for the messages array.",
  notAssistant: "A selected training index does not point to an assistant message.",
  duplicateTarget: "A training index appears more than once.",
  emptyTarget: "A selected assistant turn has neither text content nor tool calls.",
  failedTarget: "A selected model turn failed with an error; edit the reply before saving.",
  unfinishedTarget: "A selected model turn did not finish cleanly; edit the reply before saving.",
  invalidArguments: "A tool call has empty, malformed, or non-object JSON arguments.",
  orphanResult: "A tool message does not match any preceding assistant tool_call_id.",
  splitConflict: "Requested split conflicts with another example in the same group.",
  invalidInput: "Row does not match the Example input schema.",
  sourceUnavailable: "Referenced workspace trace is missing, erased, or not ready.",
  targetConflict: "This target is already claimed by another example in the dataset.",
  resentTarget: "A selected turn was resent after an earlier edit; edit the reply before saving."
}

export const OfflineFilter = Schema.TaggedUnion({
  Passed: {},
  Reward: { check: ScorerName, minScore: Score.Score },
  Repeat: Trials.Repeat.fields
}).annotate({ identifier: "DatasetOfflineFilter" })

export type OfflineFilter = typeof OfflineFilter.Type

export const SourceRef = Schema.TaggedUnion({
  ReplayReply: { reply: Run.ReplyRef },
  ReplayRun: {
    run: RunId,
    subject: Schema.optional(Trials.StoredSubject),
    whereFailed: Schema.optional(Trials.StoredSubject),
    check: ScorerName,
    minScore: Score.Score
  },
  Trace: {
    branch: TraceReading.Ref,
    allTurns: Schema.optional(Schema.Boolean)
  },
  OfflineReply: { reply: OfflineRun.ReplyRef },
  OfflineRun: {
    run: RunId,
    filter: OfflineFilter,
    allTurns: Schema.optional(Schema.Boolean)
  }
}).annotate({ identifier: "DatasetSourceRef" })

export type SourceRef = typeof SourceRef.Type

export const PreviewCursor = Schema.TaggedUnion({
  Replay: Struct.pick(Origin.cases.Replay.fields, ["run", "branch", "point"]),
  Offline: { trace: TraceRecording.PublicId }
}).annotate({ identifier: "DatasetPreviewCursor" })

export type PreviewCursor = typeof PreviewCursor.Type

export const SelectInput = Schema.Struct({
  source: SourceRef,
  patch: Schema.optional(Example.Patch),
  split: Schema.optional(Example.Split),
  cursor: Schema.optional(PreviewCursor)
}).annotate({ identifier: "DatasetSelectInput" })

export type SelectInput = typeof SelectInput.Type

export const PreviewComparison = Replay.Answer.mapFields((fields) => ({
  ...Struct.omit(fields, ["selection"]),
  reply: Example.Assistant
})).annotate({ identifier: "DatasetPreviewComparison" })

export type PreviewComparison = typeof PreviewComparison.Type

export const PreviewItem = Schema.Struct({
  example: Example.Input,
  origin: Origin,
  issues: Schema.Array(Rejection),
  replyRef: Schema.optional(Schema.Union([Run.ReplyRef, OfflineRun.ReplyRef])),
  comparison: Schema.optional(PreviewComparison),
  notSent: Replay.Answer.fields.notSent,
  trialFailed: Schema.optional(Replay.Answer.fields.trialFailed)
}).annotate({ identifier: "DatasetPreviewItem" })

export type PreviewItem = typeof PreviewItem.Type

const ReplayPreviewCoverage = Schema.Struct({
  source: Replay.Coverage,
  comparison: Schema.optional(Replay.Coverage),
  unavailable: Check.Count
}).annotate({ identifier: "DatasetReplayCoverage" })

const RecordedPreviewCoverage = Schema.Struct({
  traces: Check.Count,
  turns: Check.Count,
  skipped: Check.Count,
  unrecorded: Check.Count,
  unavailable: Check.Count
}).annotate({ identifier: "DatasetRecordedCoverage" })

export const PreviewCoverage = Schema.TaggedUnion({
  Replay: ReplayPreviewCoverage.fields,
  Recorded: RecordedPreviewCoverage.fields
}).annotate({ identifier: "DatasetPreviewCoverage" })

export type PreviewCoverage = typeof PreviewCoverage.Type

export const PreviewPage = Schema.Struct({
  items: Schema.Array(PreviewItem),
  coverage: PreviewCoverage,
  next: Schema.optional(PreviewCursor)
}).annotate({ identifier: "DatasetPreviewPage" })

export type PreviewPage = typeof PreviewPage.Type

const RevisionMeta = {
  id: ExampleId,
  revision: RevisionId,
  createdAt: Time.EpochMillis,
  createdBy: Actor,
  origin: Origin
}

export const NativeRow = Example.Example.mapFields(Struct.assign(RevisionMeta)).annotate({
  identifier: "DatasetNativeRow"
})

export type NativeRow = typeof NativeRow.Type

export const FileInput = Schema.Union([NativeRow, Example.Input]).annotate({ identifier: "DatasetFileInput" })

export type FileInput = typeof FileInput.Type

export const ImportInput = Schema.Struct({
  rows: Schema.NonEmptyArray(FileInput).check(Schema.isMaxLength(IMPORT_BATCH)),
  split: Schema.optional(Example.Split),
  preview: Schema.Boolean
}).annotate({ identifier: "ImportDatasetExamples" })

export type ImportInput = typeof ImportInput.Type

const SavedFields = {
  id: ExampleId,
  revision: RevisionId,
  split: Example.Split,
  group: Check.GroupKey
}

export const Outcome = Schema.TaggedUnion({
  Saved: SavedFields,
  Existing: SavedFields,
  Rejected: { issues: Schema.Array(Rejection) }
}).annotate({ identifier: "DatasetAddOutcome" })

export type Outcome = typeof Outcome.Type

export const Addition = Schema.Struct({
  items: Schema.Array(Outcome),
  coverage: Schema.optional(PreviewCoverage),
  next: Schema.optional(PreviewCursor)
}).annotate({ identifier: "DatasetAddition" })

export type Addition = typeof Addition.Type

export const ExampleSummary = Schema.Struct({
  ...SavedFields,
  targets: Check.Count,
  origin: Check.OriginKind,
  source: Schema.optional(TraceRecording.PublicId),
  createdAt: Time.EpochMillis,
  updatedAt: Time.EpochMillis
}).annotate({ identifier: "DatasetExampleSummary" })

export type ExampleSummary = typeof ExampleSummary.Type

export const ExamplePage = Paging.page("DatasetExamplePage", ExampleSummary, ExampleId)

export type ExamplePage = typeof ExamplePage.Type

export const GroupFilter = Schema.Union([Check.GroupKey, Example.Group]).annotate({
  identifier: "DatasetGroupFilter"
})

export type GroupFilter = typeof GroupFilter.Type

export const ExamplesQuery = Schema.Struct({
  version: Schema.optional(VersionParam),
  split: Schema.optional(Example.Split),
  group: Schema.optional(GroupFilter),
  cursor: Schema.optional(ExampleId)
}).annotate({ identifier: "DatasetExamplesQuery" })

export type ExamplesQuery = typeof ExamplesQuery.Type

export const ExampleDetail = Schema.Struct({
  ...RevisionMeta,
  groupKey: Schema.optional(Check.GroupKey),
  example: Example.Example,
  removedAt: Schema.optional(Time.EpochMillis)
}).annotate({ identifier: "DatasetExampleDetail" })

export type ExampleDetail = typeof ExampleDetail.Type

export const EditInput = Schema.Struct({
  revision: RevisionId,
  change: Example.Edit
}).annotate({ identifier: "EditDatasetExample" })

export type EditInput = typeof EditInput.Type

export const VersionInput = Schema.Struct({
  against: Schema.Array(TasksetAddress)
}).annotate({ identifier: "CreateDatasetVersion" })

export type VersionInput = typeof VersionInput.Type

export const CheckInput = VersionInput.mapFields(Struct.assign({
  version: Schema.optional(Version)
})).annotate({ identifier: "CheckDataset" })

export type CheckInput = typeof CheckInput.Type

export const ErasureRecord = Retention.Change.mapFields(Struct.assign({
  removed: Check.Count,
  digest: Digest
})).annotate({ identifier: "DatasetVersionErasure" })

export type ErasureRecord = typeof ErasureRecord.Type

export const VersionSnapshot = Schema.Struct({
  version: Version,
  digest: Digest,
  createdAt: Time.EpochMillis,
  createdBy: Actor,
  splits: SplitCounts,
  protected: Schema.Array(TasksetAddress),
  check: Check.CheckReport,
  erasures: Schema.Array(ErasureRecord)
}).annotate({ identifier: "DatasetVersionSnapshot" })

export type VersionSnapshot = typeof VersionSnapshot.Type

export const VersionPage = Paging.page("DatasetVersionPage", VersionSnapshot, Version)

export type VersionPage = typeof VersionPage.Type

export const VersionDiff = Schema.Struct({
  from: Version,
  to: Schema.optional(Version),
  added: Schema.Array(ExampleId),
  removed: Schema.Array(ExampleId),
  changed: Schema.Array(Schema.Struct({
    id: ExampleId,
    from: RevisionId,
    to: RevisionId,
    splitChanged: Schema.Boolean
  }))
}).annotate({ identifier: "DatasetVersionDiff" })

export type VersionDiff = typeof VersionDiff.Type

export const ExportInput = Schema.Struct({
  digest: Digest,
  cursor: Schema.optional(ExampleId)
}).annotate({ identifier: "ExportDatasetPage" })

export type ExportInput = typeof ExportInput.Type

export const ExportPage = Schema.Struct({
  version: Version,
  digest: Digest,
  items: Schema.Array(NativeRow),
  next: Schema.optional(ExampleId)
}).annotate({ identifier: "DatasetExportPage" })

export type ExportPage = typeof ExportPage.Type

export const ExportManifest = Schema.Struct({
  dataset: DatasetAddress,
  version: Version,
  digest: Digest,
  splits: SplitCounts,
  files: Schema.Record(Example.Split, Schema.String),
  protected: Schema.Array(TasksetAddress),
  erasures: Schema.Array(ErasureRecord),
  exportedAt: Time.EpochMillis
}).annotate({ identifier: "DatasetExportManifest" })

export type ExportManifest = typeof ExportManifest.Type

export class NotFound extends Schema.TaggedError<NotFound>()("DatasetNotFound", {
  dataset: DatasetAddress
}, { httpApiStatus: 404 }) {}

export class NameTaken extends Schema.TaggedError<NameTaken>()("DatasetNameTaken", {
  dataset: DatasetAddress
}, { httpApiStatus: 409 }) {}

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("DatasetCursorNotFound", {
  cursor: Id
}, { httpApiStatus: 404 }) {}

export class PreviewCursorNotFound extends Schema.TaggedError<PreviewCursorNotFound>()("DatasetPreviewCursorNotFound", {
  cursor: PreviewCursor
}, { httpApiStatus: 404 }) {}

export class SubjectRequired extends Schema.TaggedError<SubjectRequired>()("DatasetSubjectRequired", {
  run: RunId
}, { httpApiStatus: 422 }) {}

export class ExampleNotFound extends Schema.TaggedError<ExampleNotFound>()("DatasetExampleNotFound", {
  dataset: DatasetAddress,
  id: ExampleId
}, { httpApiStatus: 404 }) {}

export class RevisionStale extends Schema.TaggedError<RevisionStale>()("DatasetRevisionStale", {
  id: ExampleId,
  current: RevisionId
}, { httpApiStatus: 409 }) {}

export class SourceGone extends Schema.TaggedError<SourceGone>()("DatasetSourceGone", {}, { httpApiStatus: 409 }) {}

export class VersionNotFound extends Schema.TaggedError<VersionNotFound>()("DatasetVersionNotFound", {
  dataset: DatasetAddress,
  version: Version
}, { httpApiStatus: 404 }) {}

export class VersionChanged extends Schema.TaggedError<VersionChanged>()("DatasetVersionChanged", {
  version: Version,
  digest: Digest
}, { httpApiStatus: 409 }) {}

export class OverlapFound extends Schema.TaggedError<OverlapFound>()("DatasetOverlapFound", {
  overlap: Schema.Array(Check.Overlap)
}, { httpApiStatus: 409 }) {}
