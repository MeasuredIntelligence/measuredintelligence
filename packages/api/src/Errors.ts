import { Time } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { ModelId, RunId, WorkloadName } from "./internal/reportIds.ts"

export class WorkloadNotFound extends Schema.TaggedError<WorkloadNotFound>()("WorkloadNotFound", {
  workload: WorkloadName
}, { httpApiStatus: 404, description: "No workload by this name exists in the caller's org." }) {}

export class RunNotFound extends Schema.TaggedError<RunNotFound>()("RunNotFound", {
  run: RunId
}, { httpApiStatus: 404, description: "No score run with this id exists." }) {}

export class RunSubjectNotInPool extends Schema.TaggedError<RunSubjectNotInPool>()("RunSubjectNotInPool", {
  workload: WorkloadName,
  model: ModelId
}, {
  httpApiStatus: 409,
  description: "The model named isn't in the workload's pool, and a run can only score a model that is."
}) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}, {
  httpApiStatus: 401,
  description: "The request carries no valid credential, or names an org its caller isn't a member of."
}) {}

export class Unavailable extends Schema.TaggedError<Unavailable>()("ServiceUnavailable", {}, {
  httpApiStatus: 503,
  description: "Something the request needs couldn't be reached. Retry the request."
}) {}

export class TooManyAttempts extends Schema.TaggedError<TooManyAttempts>()("TooManyAttempts", {
  message: Schema.String,
  retryAfter: Time.Seconds
}, {
  httpApiStatus: 429,
  description:
    "Too many requests. Send the request again after `retryAfter` seconds, which the `Retry-After` header also gives."
}) {}
