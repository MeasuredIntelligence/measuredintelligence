import { Time } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { DatasetAddress, DatasetVersion, EndUserId, Hex128, RunId, TasksetAddress, WorkloadName } from "../Ids.ts"
import * as TraceRecording from "./TraceRecording.ts"

export const Evictable = Schema.Struct({
  traces: Schema.Int.annotateKey({
    description: "How many of the workload's production traces (or the org's workloads') are past the window they " +
      "would have, and would be deleted once it is saved, on the next hourly passes."
  }),
  held: Schema.Int.annotateKey({
    description: "How many more are past that window but kept, because a taskset or a run holds them."
  })
}).annotate({ identifier: "CaptureEvictable" })

export type Evictable = typeof Evictable.Type

export const Selection = Schema.Union([
  Schema.Struct({ trace: TraceRecording.PublicId }),
  Schema.Struct({
    endUser: EndUserId,
    workload: Schema.optional(WorkloadName).annotateKey({ description: "Only this workload's." })
  })
]).annotate({ identifier: "TraceSelection" })

export type Selection = typeof Selection.Type

export const Change = Schema.Struct({
  at: Time.EpochMillis,
  removed: Schema.Int.annotateKey({ description: "How many records the latest explicit erasure removed." })
}).annotate({ identifier: "TraceErasureChange" })

export type Change = typeof Change.Type

export const Digest = Hex128.pipe(Schema.brand("ErasureDigest")).annotate({ identifier: "TraceErasureDigest" })

export type Digest = typeof Digest.Type

export const DatasetImpact = Schema.Struct({
  dataset: DatasetAddress,
  examples: Schema.Int,
  revisions: Schema.Int,
  versions: Schema.Array(Schema.Struct({
    version: DatasetVersion,
    removed: Schema.Int
  }))
}).annotate({ identifier: "TraceErasureDatasetImpact" })

export type DatasetImpact = typeof DatasetImpact.Type

export const Impact = Schema.Struct({
  digest: Digest,
  tasksets: Schema.Array(Schema.Struct({ taskset: TasksetAddress, branches: Schema.Int, revisions: Schema.Int })),
  runs: Schema.Array(Schema.Struct({
    run: RunId,
    branches: Schema.optional(Schema.Int).annotateKey({
      description: "Branches removed from a prompt-filtered run's taskset total, including branches it skipped."
    }),
    trials: Schema.Int,
    sessions: Schema.Int,
    attempts: Schema.Int,
    judges: Schema.Int
  })),
  datasets: Schema.optional(Schema.Array(DatasetImpact))
}).annotate({ identifier: "TraceErasureImpact" })

export type Impact = typeof Impact.Type

export class Conflict extends Schema.TaggedError<Conflict>()("TraceErasureConflict", {
  reason: Schema.Literals(["Changed", "RolloutPending", "Unresolved", "Unsupported"])
}, {
  httpApiStatus: 409,
  description:
    "The preview changed, erasure rollout is not ready, or some copies cannot be verified. Nothing was erased."
}) {}

export const Erase = Schema.TaggedUnion({
  Preview: { select: Selection },
  Confirm: {
    select: Selection,
    digest: Digest.annotateKey({ description: "The digest from a preview of the same selection." })
  }
}).annotate({ identifier: "EraseTraces" })

export type Erase = typeof Erase.Type

export const Erasure = Schema.Struct({
  deleted: Schema.Array(TraceRecording.PublicId).annotateKey({
    description: "Every trace selected for erasure."
  }),
  impact: Impact
}).annotate({ identifier: "TraceErasure" })

export type Erasure = typeof Erasure.Type

export const Delete = Schema.Struct({
  select: Selection,
  preview: Schema.Boolean.annotateKey({ description: "Delete nothing, and answer what would be deleted." })
}).annotate({ identifier: "DeleteTraces" })

export type Delete = typeof Delete.Type

export const Held = Schema.Struct({
  trace: TraceRecording.PublicId,
  tasksets: Schema.Array(TasksetAddress).annotateKey({ description: "The tasksets that include it." }),
  runs: Schema.Array(RunId).annotateKey({
    description: "The runs that scored it, or, for an eval trace, the run it belongs to."
  })
}).annotate({ identifier: "TraceHeld" })

export type Held = typeof Held.Type

export const DELETE_LIMIT = 1000

export const Deletion = Schema.Struct({
  deleted: Schema.Array(TraceRecording.PublicId).annotateKey({
    description: `The traces deleted, or, as a preview, those that would be: at most ${DELETE_LIMIT} a call.`
  }),
  more: Schema.Boolean.annotateKey({
    description: "More traces the selection names could be deleted than one call deletes: call again for the rest."
  }),
  settling: Schema.Array(TraceRecording.PublicId).annotateKey({
    description: "The traces still being recorded, which aren't deleted until they settle, usually a few minutes " +
      "after their last turn."
  }),
  held: Schema.Array(Held).annotateKey({ description: "The traces a taskset or a run holds, which aren't deleted." })
}).annotate({ identifier: "TraceDeletion" })

export type Deletion = typeof Deletion.Type
