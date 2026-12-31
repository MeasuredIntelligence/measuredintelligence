import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import { WorkloadNotFound } from "../../Errors.ts"
import * as RequestFailure from "../../Inference/RequestFailure.ts"
import { Connection } from "../Database.ts"
import { InOrg } from "./Params.ts"

export class Errors extends HttpApiGroup.make("errors")
  .add(
    HttpApiEndpoint.get("list", "/errors", {
      params: InOrg.fields,
      query: { ...RequestFailure.Filter.fields, cursor: Schema.optionalKey(RequestFailure.Id) },
      success: RequestFailure.Page,
      error: [WorkloadNotFound, RequestFailure.CursorNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List the org's failed requests",
      description: "The inference requests that failed in the last 30 days, newest first (`sort=oldest` for oldest " +
        "first), a page at a time, with how many the filters keep (`total`, exact up to 10,000). `workload` keeps one " +
        "workload's, `reason` those that failed for that reason, and `since` those received at or after it. Requests " +
        "evals sent are left out unless `evals=include`. Failures usually appear within a few seconds. " +
        "Logging limits and outages can leave gaps. " +
        "Pass a page's `next` as `cursor`, with the same filters, for the page after it."
    })),
    HttpApiEndpoint.get("groups", "/error-groups", {
      params: InOrg.fields,
      query: RequestFailure.GroupsFilter.fields,
      success: RequestFailure.Groups,
      error: WorkloadNotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "Count the org's failed requests by reason",
      description: "The failed requests of the last 30 days that the filters keep, counted by reason, the most " +
        "frequent first, each with when the latest was received."
    })),
    HttpApiEndpoint.get("get", "/errors/:request", {
      params: { ...InOrg.fields, request: RequestFailure.Id },
      success: RequestFailure.RequestFailure,
      error: RequestFailure.NotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "Read a failed request",
      description: `By the id its response's \`${RequestFailure.REQUEST_ID_HEADER}\` header gave, an eval's too. Its ` +
        "`trace`, when the call was recorded, holds the messages it sent and the provider's own error."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org")
  .annotateMerge(OpenApi.annotations({
    title: "Errors",
    description: "The org's failed inference requests, by their request ids"
  }))
{}
