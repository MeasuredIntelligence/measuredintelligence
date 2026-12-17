import { Schema } from "effect"
import { EndUserId, RunId, TasksetAddress, WorkloadName } from "../Ids.ts"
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
