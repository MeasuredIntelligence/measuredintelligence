import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { SignedIn, TooManyAttempts } from "../../Auth/Auth.ts"
import { OrgId } from "../../Ids.ts"
import * as OrgAccess from "../../Org/OrgAccess.ts"
import { Connection } from "../Database.ts"

const CreateOrg = Schema.Struct({
  name: OrgAccess.Name,
  idempotencyKey: Schema.optional(OrgAccess.IdempotencyKey)
}).annotate({ identifier: "CreateOrg" })

export class Orgs extends HttpApiGroup.make("orgs")
  .add(
    HttpApiEndpoint.get("list", "/", {
      query: { cursor: Schema.optional(OrgId) },
      success: OrgAccess.Page,
      error: OrgAccess.CursorNotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "List the caller's orgs",
      description: "Every org the caller is a member of, whatever its state, with their role in it. By name, a page " +
        "at a time, with how many there are: pass a page's `next` as `cursor` for the page after it."
    })),
    HttpApiEndpoint.post("create", "/", {
      payload: CreateOrg,
      success: OrgAccess.Membership,
      error: TooManyAttempts
    }).annotateMerge(OpenApi.annotations({
      summary: "Create an org",
      description: "Owned by the caller, its only owner, under a slug derived from its name. It starts `pending`, " +
        "until an operator enables it. Pass `idempotencyKey` so retries return the same org."
    }))
  )
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs")
  .annotateMerge(OpenApi.annotations({
    title: "Orgs",
    description: "The orgs the caller belongs to"
  }))
{}
