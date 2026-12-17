import { Context, Record, type Redacted, Schema } from "effect"
import { HttpClientRequest } from "effect/http"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSecurity, OpenApi } from "effect/http-api"
import type { SqlClient } from "effect/sql"
import {
  RunNotFound,
  RunSubjectNotInPool,
  TooManyAttempts,
  Unauthorized,
  Unavailable,
  WorkloadNotFound
} from "../Errors.ts"
import { type ApiKeyId, type OrgId, RunId } from "../internal/reportIds.ts"
import * as Labels from "../Label/Labels.ts"
import * as OfflineReport from "../Scoring/OfflineReport.ts"
import { Connection } from "./Database.ts"

export interface Caller {
  readonly org: OrgId
  readonly keyId: ApiKeyId
}

export class CurrentCaller
  extends Context.Service<CurrentCaller, Caller>()("@measuredintelligence/api/Api/ReportApi/CurrentCaller")
{}

const ApiKeyBearer = HttpApiSecurity.bearer.pipe(
  HttpApiSecurity.annotate(OpenApi.Description, "The org's API key: the one its agent calls the Gateway with.")
)

export class KeyHolder extends HttpApiMiddleware.Service<
  KeyHolder,
  { requires: SqlClient.SqlClient; provides: CurrentCaller }
>()(
  "@measuredintelligence/api/Api/ReportApi/KeyHolder",
  {
    requiredForClient: true,
    security: { bearer: ApiKeyBearer },
    error: [Unauthorized, Unavailable, TooManyAttempts]
  }
) {}

export class BodyLimit extends HttpApiMiddleware.Service<BodyLimit>()(
  "@measuredintelligence/api/Api/ReportApi/BodyLimit",
  { error: OfflineReport.RequestTooLarge }
) {}

export const layerClient = (key: Redacted.Redacted<string>) =>
  HttpApiMiddleware.layerClient(
    KeyHolder,
    ({ next, request }) => next(HttpClientRequest.bearerToken(request, key))
  )

const OfRun = { run: RunId }

const describing = (descriptions: Readonly<Record<string, string>>) => (operation: Record<string, any>) => ({
  ...operation,
  responses: {
    ...operation["responses"],
    ...Record.map(descriptions, (description, status) => ({ ...operation["responses"][status], description }))
  }
})

const noKey = { 401: "No API key, or one that is unknown or revoked, or whose org isn't active." }

const Closed = Schema.Struct({}).annotate({
  identifier: "OfflineRunClosed",
  description: "The run is closed for this opener. The body is empty."
})

class Runs extends HttpApiGroup.make("runs")
  .add(
    HttpApiEndpoint.post("open", "/", {
      payload: OfflineReport.Open,
      success: OfflineReport.Opened,
      error: [WorkloadNotFound, RunSubjectNotInPool, OfflineReport.TasksetIsReplay, Labels.TooMany, TooManyAttempts]
    }).annotateMerge(OpenApi.annotations({
      summary: "Open an offline run",
      description: "Of a suite's taskset, `<workload>/<taskset>`, on `model`, any of the workload's pool " +
        "(`RunSubjectNotInPool` when it isn't), or the workload's primary when it names none. The workload must exist " +
        "(`WorkloadNotFound`); its first run of a taskset by that name creates it, and a replay taskset's name is " +
        "`OfflineTasksetIsReplay`. Answers the run's id and the model it serves: send its `x-measured-eval` header, " +
        "`<run>; workload=<workload>; model=<model>`, and a session of its own, on each of a scenario's model calls.",
      transform: describing(noKey)
    })),
    HttpApiEndpoint.post("report", "/:run/reports", {
      params: OfRun,
      payload: OfflineReport.Reports,
      success: OfflineReport.Reported,
      error: [RunNotFound, OfflineReport.RunNotOpen, TooManyAttempts]
    }).annotateMerge(OpenApi.annotations({
      summary: "Report scenarios to an offline run",
      description: "1 to 100 reports, each one run of a scenario as the harness scored it, stored in one " +
        "transaction. Answers one result per report, in the order sent: stored, with its trace and its repeat, the " +
        "run of its scenario it is, from 0; or refused, with a `code`, a sentence, and the bound it broke, if one did, " +
        "the others stored as if it weren't sent: a report past a bound on one (its task's bytes as JSON, a reason's " +
        "length, its judge calls) is refused with that bound as `limit`. A task sent as its id alone takes the " +
        "content an earlier report in the request sent for its scenario, or else the revision of it the run last " +
        "stored, so a scenario's content need be sent once a run; a run that stored none stores the id alone as the " +
        "scenario's content. A session already " +
        "reported answers what was stored for it, so a request sent again stores nothing twice. A run that isn't " +
        "open takes none (`OfflineRunNotOpen`), a body past its bound in bytes is `OfflineRequestTooLarge`, and " +
        "past the org's budget, `TooManyAttempts`: either way nothing is stored, and the same request can be sent " +
        "again, after `retryAfter` seconds for the latter.",
      transform: describing(noKey)
    })),
    HttpApiEndpoint.post("close", "/:run/close", {
      params: OfRun,
      payload: OfflineReport.Close,
      success: Closed,
      error: [RunNotFound, OfflineReport.RunNotOpen, OfflineReport.OpenerNotFound, TooManyAttempts]
    }).annotateMerge(OpenApi.annotations({
      summary: "Close an offline run",
      description: "Closes the run for `opener`, the opener its open answered (`OfflineRunOpenerNotFound` for " +
        "another), once the reports in flight are stored. The last of its openers to close completes it, and it " +
        "takes no more reports until one opens it again by its key; its result is stored on it as it completes. " +
        "Closing again for an opener that closed, or a completed run, answers as the first close did, so a close can " +
        "be sent again. An opener that never closes leaves the run open.",
      transform: describing({
        ...noKey,
        409: "The run can't be closed: it isn't an offline run, or it is neither open nor completed."
      })
    }))
  )
  .middleware(KeyHolder)
  .middleware(Connection)
  .middleware(BodyLimit)
  .prefix("/api/report/v1/runs")
  .annotateMerge(OpenApi.annotations({
    title: "Runs",
    description: "Offline runs: a suite's scenarios, run and scored by its own harness, reported as they finish"
  }))
{}

export class Api extends /* @__PURE__ */ HttpApi.make("ambral-report")
  .add(Runs)
  .annotateMerge(OpenApi.annotations({ title: "Measured Intelligence Report API", version: "1" }))
  .annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" })
{}
