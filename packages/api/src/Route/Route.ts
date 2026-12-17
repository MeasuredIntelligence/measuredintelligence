import { Schema } from "effect"
import { ModelId, WorkloadName } from "../Ids.ts"
import * as Capture from "../Org/Capture.ts"

export class ZdrUnavailable extends Schema.TaggedError<ZdrUnavailable>()("ZdrUnavailable", {
  model: ModelId,
  workload: WorkloadName,
  setBy: Capture.SetBy.annotateKey({
    description: "Whose setting asks for zero-retention inference: `org`, its org's choice, which only an owner " +
      "changes and no workload's own setting loosens; or `workload`, the workload's own."
  })
}, { httpApiStatus: 422 }) {}
