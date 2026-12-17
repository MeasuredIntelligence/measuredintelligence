import { Schema } from "effect"
import { ModelId, WorkloadName } from "../Ids.ts"
import * as Retention from "../Trace/Retention.ts"

export const Unserved = Schema.Struct({ workload: WorkloadName, model: ModelId }).annotate({
  identifier: "CaptureUnservedWorkload"
})

export type Unserved = typeof Unserved.Type

export const Preview = Schema.Struct({
  deletes: Retention.Evictable,
  unserved: Schema.Array(Unserved).annotateKey({
    description: "The workloads whose primary or baseline no provider that keeps nothing of a call serves, by the " +
      "rule a workload's own `zero_retention` is checked by: under the choice, the Gateway refuses their requests " +
      "with `403 zdr_unavailable`. Empty for a choice that lets calls go to any provider."
  })
}).annotate({ identifier: "CaptureOrgPreview" })

export type Preview = typeof Preview.Type
