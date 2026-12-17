import { Trace } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import { WorkloadNotFound } from "../../Errors.ts"
import * as Retention from "../../Trace/Retention.ts"
import * as TraceReading from "../../Trace/TraceReading.ts"
import * as TraceRecording from "../../Trace/TraceRecording.ts"
import { Connection } from "../Database.ts"
import { InOrg } from "./Params.ts"

export class Traces extends HttpApiGroup.make("traces")
  .add(
    HttpApiEndpoint.get("list", "/traces", {
      params: InOrg.fields,
      query: { ...TraceReading.Filter.fields, cursor: Schema.optionalKey(TraceRecording.PublicId) },
      success: TraceReading.Page,
      error: [WorkloadNotFound, TraceReading.CursorNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List the org's recorded traces",
      description: "Production's traces, newest first (`sort=oldest` for oldest first), a page at a time, with how " +
        "many the filters keep (`total`, exact up to 10,000), each with a preview of its latest branch: an eval's " +
        "traces are left out. `workload` keeps one workload's, `endUser` those that served the customer's end user of " +
        "that id, `since` those recorded at or after it, and `label=k=v` those labelled `k` with value `v` " +
        "(`label=k`, with any value); repeated, each must hold. Pass a page's `next` as `cursor`, with the same " +
        "filters, for the page after it."
    })),
    HttpApiEndpoint.get("get", "/traces/:trace", {
      params: { ...InOrg.fields, trace: TraceReading.Ref },
      success: TraceReading.Detail,
      error: [TraceReading.NotFound, TraceReading.BranchNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Read a recorded trace",
      description:
        "A production trace, or an eval's, whose `info` names its run. `tr_…`: every branch, each named by its leaf, the latest first, each with the tools its root " +
        "offered. `tr_…:<leaf>`: only the branch ending at that leaf."
    })),
    HttpApiEndpoint.get("getRaw", "/traces/:trace/raw", {
      params: { ...InOrg.fields, trace: TraceRecording.PublicId },
      success: Trace.Trace,
      error: TraceReading.NotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "Read a recorded trace as stored",
      description: "The whole trace as stored, a production trace or an eval's, every node and call, in verifiers' " +
        "trace format, which verifiers loads."
    })),
    HttpApiEndpoint.post("delete", "/traces/deletions", {
      params: InOrg.fields,
      payload: Retention.Delete,
      success: Retention.Deletion,
      error: [TraceReading.NotFound, WorkloadNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Delete recorded traces now",
      description:
        "Deletes one trace, by its `tr_…` id, or every production trace that served an end user (`workload` " +
        "keeps one workload's), whole: its messages, tools, replies, calls, labels and end user. A trace a taskset or " +
        "a run holds isn't deleted, and is answered with what holds it; an eval's trace is always held, by its run. " +
        "One still being recorded isn't deleted either, until it settles, usually a few minutes after its last turn. " +
        "Its rows go at once, and what is stored beside them within about a minute. At most 1,000 traces are " +
        "deleted a call: `more` says to call again. `preview` deletes nothing, and answers what " +
        "would be deleted."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org")
  .annotateMerge(OpenApi.annotations({
    title: "Traces",
    description: "The org's recorded traces, production's and its evals', by their `tr_…` ids"
  }))
{}
