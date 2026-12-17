import { Time } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { Actor } from "../Ids.ts"
import * as Capture from "./Capture.ts"

export const Setting = Schema.Struct({
  dataHandling: Capture.DataHandling,
  changedAt: Schema.optional(Time.EpochMillis).annotateKey({
    description: "When the org's choice last changed; absent until it is first changed."
  }),
  changedBy: Schema.optional(Actor).annotateKey({ description: "Who last changed the org's choice." })
}).annotate({ identifier: "CaptureOrgSetting" })

export type Setting = typeof Setting.Type
