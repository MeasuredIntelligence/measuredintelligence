import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import { ModelId } from "../../Ids.ts"
import * as CodingAgentModels from "../../Model/CodingAgentModels.ts"
import * as Offer from "../../Model/Offer.ts"
import * as Recommended from "../../Model/Recommended.ts"
import * as WorkloadConnection from "../../Workload/WorkloadConnection.ts"
import { Connection } from "../Database.ts"
import { InOrg } from "./Params.ts"

export class Models extends HttpApiGroup.make("models")
  .add(
    HttpApiEndpoint.get("recommended", "/recommended", {
      params: InOrg.fields,
      success: Recommended.Page
    }).annotateMerge(OpenApi.annotations({
      summary: "List the models Measured Intelligence recommends to the org",
      description:
        "The models Measured Intelligence recommends that the org can call now, under its data handling, in the order " +
        "recommended."
    })),
    HttpApiEndpoint.get("codingAgent", "/coding-agent", {
      params: InOrg.fields,
      success: CodingAgentModels.Offered
    }).annotateMerge(OpenApi.annotations({
      summary: "Read the coding-agent models Measured Intelligence recommends to the org",
      description:
        "The primary and fast models Measured Intelligence recommends for coding agents that the org can call now, " +
        "under its routing and data handling. Each is absent when unset or not callable."
    })),
    HttpApiEndpoint.get("list", "/", {
      params: InOrg.fields,
      query: { ...Offer.Query.fields, cursor: Schema.optional(ModelId) },
      success: Offer.Page,
      error: Offer.CursorNotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "List the models available to the org",
      description:
        "By id, a page at a time, with how many there are, each at Measured Intelligence's price for its calls now: " +
        "those of one `family` when it is given, with `zeroRetention=true` only those a provider serves keeping " +
        "nothing of a call, and with `callable=true` only those the org can call now under its data handling. Pass " +
        "a page's `next` as `cursor`, with the same `family`, `zeroRetention` and `callable`, for the page after it."
    })),
    HttpApiEndpoint.get("endpoint", "/endpoint", {
      params: InOrg.fields,
      success: WorkloadConnection.Endpoint
    }).annotateMerge(OpenApi.annotations({
      summary: "Read where the org sends its requests",
      description: "The Gateway's base URL for OpenAI's Chat Completions (`baseUrl`) and for Anthropic's Messages " +
        "(`messagesBaseUrl`), which every model the org is offered is called through."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org/models")
  .annotateMerge(OpenApi.annotations({
    title: "Models",
    description: "The models available to the org"
  }))
{}
