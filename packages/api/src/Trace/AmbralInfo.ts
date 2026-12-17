import { Schema } from "effect"
import { EndUserId, ModelId, ModelName, PromptVersion, RunId, SessionId, WorkloadId, WorkloadName } from "../Ids.ts"
import * as Labels from "../Label/Labels.ts"

export const INFO_KEY = "ambral"

const Via = Schema.String.check(Schema.isPattern(/^(session_id|x-session-id|x-.+-session-id)$/)).annotate({
  identifier: "SessionVia"
})

export const ExplicitSession = Schema.Struct({
  source: Schema.Literal("explicit"),
  id: SessionId,
  via: Via
}).annotate({ identifier: "ExplicitSession" })

export type ExplicitSession = typeof ExplicitSession.Type

const UnspecifiedSession = Schema.Struct({
  source: Schema.Literal("unspecified"),
  id: SessionId
}).annotate({ identifier: "UnspecifiedSession" })

export const Session = Schema.Union([ExplicitSession, UnspecifiedSession]).annotate({ identifier: "Session" })

export type Session = typeof Session.Type

export const AmbralInfo = Schema.Struct({
  kind: Schema.Literals(["production", "attempt", "eval"]),
  workload: WorkloadName,
  workloadId: Schema.optional(WorkloadId),
  modelId: ModelId,
  requestedModel: ModelName,
  sourcePromptVersion: PromptVersion,
  runId: Schema.optional(RunId),
  session: Schema.optional(Session),
  endUser: Schema.optional(EndUserId),
  labels: Schema.optional(Labels.Labels)
}).check(Schema.makeFilter((info) => {
  if (info.kind === "production" && info.session === undefined) {
    return { path: ["session"], issue: "a production trace has a session" }
  }

  if (info.kind === "attempt" && info.runId === undefined) {
    return { path: ["runId"], issue: "an attempt trace has a run" }
  }

  if (info.kind === "eval" && (info.session === undefined || info.runId === undefined)) {
    return {
      path: info.session === undefined ? ["session"] : ["runId"],
      issue: "an eval trace has a session and a run"
    }
  }

  return undefined
})).annotate({ identifier: "AmbralInfo" })

export type AmbralInfo = typeof AmbralInfo.Type
