import type { Time } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { PublicId } from "../Ids.ts"
import * as LegacyBrand from "../LegacyBrand.ts"

export { PublicId }

export const Status = Schema.Literals(["active", "settled"]).annotate({ identifier: "TraceStatus" })

export type Status = typeof Status.Type

export const settledAtMatchesStatus = Schema.makeFilter(
  (trace: { readonly status: Status; readonly settledAt?: Time.EpochMillis | undefined }) =>
    (trace.status === "settled") === (trace.settledAt !== undefined) ||
    { path: ["settledAt"], issue: "a trace has a settle time exactly when it is settled" }
)

export const SESSION_HEADER = "x-session-id"

export const END_USER_HEADER = LegacyBrand.headers.endUser.current

export const Outcome = Schema.Literals([
  "recorded",
  "untagged",
  "unsupported_tools",
  "not_served",
  "recordings_off",
  "not_recorded"
]).annotate({ identifier: "RecordingOutcome" })

export type Outcome = typeof Outcome.Type
