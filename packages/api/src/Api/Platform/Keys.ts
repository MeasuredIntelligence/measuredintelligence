import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import * as ApiKey from "../../ApiKey/ApiKey.ts"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import { ApiKeyId } from "../../Ids.ts"
import * as Paging from "../../Paging.ts"
import { Connection } from "../Database.ts"
import { InOrg } from "./Params.ts"

export class Keys extends HttpApiGroup.make("keys")
  .add(
    HttpApiEndpoint.post("create", "/", {
      params: InOrg.fields,
      payload: ApiKey.CreateInput,
      success: ApiKey.Created
    }).annotateMerge(OpenApi.annotations({
      summary: "Create an API key",
      description: "Answers with the key's plaintext: shown this once, never again."
    })),
    HttpApiEndpoint.get("list", "/", {
      params: InOrg.fields,
      query: { sort: Schema.optional(Paging.ByTime), cursor: Schema.optional(ApiKeyId) },
      success: ApiKey.Page,
      error: ApiKey.CursorNotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "List the org's API keys",
      description: "Every key the org has, revoked ones included, newest first (`sort=oldest` for oldest first), a " +
        "page at a time, with how many there are. Pass a page's `next` as `cursor`, with the same `sort`, for the " +
        "page after it."
    })),
    HttpApiEndpoint.delete("revoke", "/:id", {
      params: { ...InOrg.fields, id: ApiKeyId },
      success: HttpApiSchema.NoContent,
      error: ApiKey.NotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "Revoke an API key",
      description: "The key stops working. Revoking a revoked key changes nothing."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org/keys")
  .annotateMerge(OpenApi.annotations({
    title: "Keys",
    description: "The org's API keys: create, list, and revoke them"
  }))
{}
