import { Time } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { Actor, WorkloadName } from "../Ids.ts"
import * as Capture from "../Org/Capture.ts"

export const Setting = Schema.Struct({
  workload: WorkloadName,
  own: Capture.Override.annotateKey({
    description: "What the workload sets itself. A control it leaves out follows its org's."
  }),
  org: Capture.DataHandling.annotateKey({
    description: "What its org chose (`PUT /capture`), which applies to every control the workload doesn't make " +
      "stricter itself."
  }),
  effective: Capture.Capture.annotateKey({
    description: "What applies to the workload's traffic: the stricter of its own setting and its org's, control by " +
      "control. A change reaches the Gateway within about two minutes."
  }),
  changedAt: Schema.optional(Time.EpochMillis).annotateKey({
    description: "When its own setting last changed; absent until it is first set."
  }),
  changedBy: Schema.optional(Actor).annotateKey({ description: "Who last changed its own setting." })
}).annotate({ identifier: "CaptureWorkloadSetting" })

export type Setting = typeof Setting.Type
