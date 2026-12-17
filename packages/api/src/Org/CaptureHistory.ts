import { Time } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { Actor, WorkloadName } from "../Ids.ts"
import * as Paging from "../Paging.ts"
import * as Capture from "./Capture.ts"

export const ChangeId = Schema.NonEmptyString.pipe(Schema.brand("CaptureChangeId")).annotate({
  identifier: "CaptureChangeId"
})

export type ChangeId = typeof ChangeId.Type

const changed = {
  id: ChangeId,
  at: Time.EpochMillis,
  actor: Actor.annotateKey({ description: "Who made the change." })
}

export const Change = Schema.TaggedUnion({
  Org: { ...changed, before: Capture.DataHandling, after: Capture.DataHandling },
  Workload: { ...changed, workload: WorkloadName, before: Capture.Override, after: Capture.Override }
}).annotate({ identifier: "CaptureChange" })

export type Change = typeof Change.Type

export const Page = Paging.page("CaptureChangePage", Change, ChangeId)

export type Page = typeof Page.Type

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("CaptureChangeCursorNotFound", {
  cursor: ChangeId
}, { httpApiStatus: 404 }) {}
