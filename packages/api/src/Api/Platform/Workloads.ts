import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import * as Window from "../../Activity/Window.ts"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import { ModelId, WorkloadName } from "../../Ids.ts"
import * as Labels from "../../Label/Labels.ts"
import * as Model from "../../Model/Model.ts"
import * as Paging from "../../Paging.ts"
import * as Route from "../../Route/Route.ts"
import * as Workload from "../../Workload/Workload.ts"
import * as WorkloadConnection from "../../Workload/WorkloadConnection.ts"
import { Connection } from "../Database.ts"
import { InOrg, OfWorkload } from "./Params.ts"

export class Workloads extends HttpApiGroup.make("workloads")
  .add(
    HttpApiEndpoint.post("create", "/", {
      params: InOrg.fields,
      payload: Workload.CreateInput,
      success: Workload.Workload,
      error: [Model.NotFound, Model.NotOffered, Workload.NameTaken, Labels.TooMany, Route.ZdrUnavailable]
    }),
    HttpApiEndpoint.get("list", "/", {
      params: InOrg.fields,
      query: { ...Workload.Filter.fields, cursor: Schema.optional(WorkloadName) },
      success: Workload.Page,
      error: Workload.CursorNotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "List the org's workloads",
      description: "By name, a page at a time, with how many the filters keep (`total`), each with its pool. " +
        "`label=k=v` keeps those labelled `k` with value `v`, and `label=k` those labelled `k` with any value; " +
        "repeated, each must hold. Pass a page's `next` as `cursor`, with the same filters, for the page after it."
    })),
    HttpApiEndpoint.get("get", "/:workload", {
      params: OfWorkload,
      query: { range: Schema.optional(Window.Range) },
      success: WorkloadConnection.Details,
      error: Workload.NotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "Read a workload",
      description: "With how an agent connects to it (the Gateway's base URL, the model to send, and the headers), " +
        "and, when `range` is sent, its production over it (`production`): how many sessions started, their median " +
        "turns, tokens and duration, how many a run replayed, production's median score over those a run scored it on, how many each model served, and the Gateway's requests " +
        "and errors."
    })),
    HttpApiEndpoint.patch("update", "/:workload", {
      params: OfWorkload,
      payload: Workload.UpdateInput,
      success: Workload.Workload,
      error: [Workload.NotFound, Labels.TooMany]
    }).annotateMerge(OpenApi.annotations({
      summary: "Change a workload's title or labels",
      description: "Each field sent replaces the workload's, and one left out keeps it: `title: null` clears the " +
        "title, and `labels` replaces every label. Its name, pool and routing don't change. `LabelsTooMany` when " +
        "`labels` are more than a workload carries, naming how many it may."
    })),
    HttpApiEndpoint.post("addToPool", "/:workload/pool/:model", {
      params: { ...OfWorkload, model: ModelId },
      success: Workload.ChangeRecord,
      error: [Workload.NotFound, Model.NotFound, Model.NotOffered, Workload.ChangeRejected]
    }),
    HttpApiEndpoint.delete("removeFromPool", "/:workload/pool/:model", {
      params: { ...OfWorkload, model: ModelId },
      success: Workload.ChangeRecord,
      error: [Workload.NotFound, Workload.ChangeRejected]
    }),
    HttpApiEndpoint.put("setPrimary", "/:workload/primary", {
      params: OfWorkload,
      payload: Workload.SetPrimaryInput,
      success: Workload.ChangeRecord,
      error: [Workload.NotFound, Workload.ChangeRejected, Model.NotOffered, Route.ZdrUnavailable]
    }).annotateMerge(OpenApi.annotations({
      summary: "Make a pool member the workload's primary",
      description: "The model the Gateway serves the workload with, within about a minute; its baseline moves with " +
        "it. Promoting a candidate and rolling back are both this. A model outside the pool is `ChangeRejected` " +
        "(`NotInPool`), the current primary `ChangeRejected` (`AlreadyPrimary`), and a pool member the org is no " +
        "longer offered `ModelNotOffered`: no upstream lists it any more (`Withdrawn`), or the org's routing sends it " +
        "to none that does (`NotRouted`). A workload that uses zero-retention inference answers `ZdrUnavailable` for a " +
        "model no provider it may be served by keeps nothing of a call (`GET /models?zeroRetention=true` lists those " +
        "that do)."
    })),
    HttpApiEndpoint.get("listChanges", "/:workload/changes", {
      params: OfWorkload,
      query: { sort: Schema.optional(Paging.ByTime), cursor: Schema.optional(Workload.ChangeId) },
      success: Workload.ChangePage,
      error: [Workload.NotFound, Workload.ChangeCursorNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List the workload's changes",
      description: "Its creation and each change to its pool, newest first (`sort=oldest` for oldest first), a page " +
        "at a time, with how many there are. Pass a page's `next` as `cursor`, with the same `sort`, for the page " +
        "after it."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org/workloads")
  .annotateMerge(OpenApi.annotations({
    title: "Workloads",
    description: "Workloads, by name: their model pools and change histories"
  }))
{}
