import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import * as Model from "../../Model/Model.ts"
import * as Capture from "../../Org/Capture.ts"
import * as CaptureHistory from "../../Org/CaptureHistory.ts"
import * as CapturePreview from "../../Org/CapturePreview.ts"
import * as OrgCapture from "../../Org/OrgCapture.ts"
import * as Route from "../../Route/Route.ts"
import * as Retention from "../../Trace/Retention.ts"
import * as Workload from "../../Workload/Workload.ts"
import * as WorkloadCapture from "../../Workload/WorkloadCapture.ts"
import { Connection } from "../Database.ts"
import { InOrg, OfWorkload } from "./Params.ts"

export class CaptureGroup extends HttpApiGroup.make("capture")
  .add(
    HttpApiEndpoint.get("getOrg", "/capture", {
      params: InOrg.fields,
      success: OrgCapture.Setting
    }).annotateMerge(OpenApi.annotations({
      summary: "Read what the org keeps of its traffic, and which providers serve it",
      description:
        "The org's data handling, one of three choices, and who last changed it, when. It applies to every " +
        "workload, which may make it stricter but never looser (`getWorkload`)."
    })),
    HttpApiEndpoint.put("setOrg", "/capture", {
      params: InOrg.fields,
      payload: Capture.DataHandling,
      success: OrgCapture.Setting
    }).annotateMerge(OpenApi.annotations({
      summary: "Choose what the org keeps of its traffic, and which providers serve it",
      description: "Sets the org's data handling, for every workload that doesn't make it stricter itself. " +
        "`ZdrShadowEvals` and `ZdrNoShadowEvals` send its calls only to providers that keep nothing of a call, " +
        "shadow evals' replays and their judges included, and a model none of them serves is answered " +
        "`403 zdr_unavailable`. With `ZdrShadowEvals`, each production trace is deleted `days` after its last turn, " +
        "and with `ZdrNoShadowEvals` production requests aren't recorded and every production trace already recorded " +
        "is: from the next hourly pass after saving, those past it go, except those a taskset or a run holds. " +
        "A workload whose model no such provider serves has its requests refused. `previewOrg` says how many traces " +
        "would go, and which workloads would be refused; saving is never refused for either. A change reaches the " +
        "Gateway within about two minutes. Only owners and admins may set it."
    })),
    HttpApiEndpoint.post("previewOrg", "/capture/preview", {
      params: InOrg.fields,
      payload: Capture.DataHandling,
      success: CapturePreview.Preview
    }).annotateMerge(OpenApi.annotations({
      summary: "Preview what a data handling change would do",
      description: "What saving the body to `setOrg` would do, saving nothing: how many production traces of the " +
        "org's workloads are past the window each would then have (`deletes`), and how many more a taskset or a run " +
        "holds, which are kept until they're removed from it; and, for a choice that sends calls only to providers " +
        "that keep nothing, the workloads whose primary or baseline no such provider serves (`unserved`), whose " +
        "requests would be refused with `403 zdr_unavailable`."
    })),
    HttpApiEndpoint.get("listStricter", "/capture/workloads", {
      params: InOrg.fields,
      success: Schema.Array(WorkloadCapture.Setting)
    }).annotateMerge(OpenApi.annotations({
      summary: "List the workloads stricter than the org",
      description: "Each workload whose own setting makes a control stricter than the org's data handling, by name. " +
        "Every other workload follows the org's."
    })),
    HttpApiEndpoint.get("listChanges", "/capture/changes", {
      params: InOrg.fields,
      query: { cursor: Schema.optional(CaptureHistory.ChangeId) },
      success: CaptureHistory.Page,
      error: CaptureHistory.CursorNotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "List the changes to what the org and its workloads keep",
      description:
        "Each change to the org's data handling and to its workloads' own settings, newest first, a page at " +
        "a time, with how many there are. Pass a page's `next` as `cursor` for the page after it."
    })),
    HttpApiEndpoint.get("getWorkload", "/workloads/:workload/capture", {
      params: OfWorkload,
      success: WorkloadCapture.Setting,
      error: Workload.NotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "Read what a workload records, and which providers serve it",
      description: "Its own setting, what applies to its traffic (the stricter of its own and its org's, control by " +
        "control), and who last changed its own setting, when."
    })),
    HttpApiEndpoint.put("setWorkload", "/workloads/:workload/capture", {
      params: OfWorkload,
      payload: Capture.Change,
      success: WorkloadCapture.Setting,
      error: [Workload.NotFound, Model.NotOffered, Route.ZdrUnavailable]
    }).annotateMerge(OpenApi.annotations({
      summary: "Set what a workload records, and which providers serve it",
      description: "Changes the controls the body names in the workload's own setting, and leaves the rest as they " +
        "were: each takes the value sent, which applies where it is stricter than the org's, or `inherit`, which " +
        "follows the org's again. With `recording: off`, the Gateway records none of its " +
        "production requests, and answers each with `x-measured-recording: skipped; reason=recordings_off`; an eval's " +
        "calls are still recorded as their run's. With `inference: zero_retention`, its calls through the Gateway, an " +
        "offline eval run's included, go only to providers that keep nothing of a call " +
        "(`GET /models?zeroRetention=true` lists the models one serves), and a model none of them serves is answered " +
        "`403 zdr_unavailable`; so do its shadow evals' replays and their judges' calls, from each trial that starts " +
        "after the change, and a trial calling a model none of them serves fails. Setting it is " +
        "`ZdrUnavailable`, saving nothing, while no such provider serves the workload's primary. Setting it back to " +
        "`any`, or `inherit` while the org's is `any`, sends replays of the traces it recorded meanwhile to any " +
        "provider. A change reaches the Gateway within about two minutes. " +
        "With a window (`Days`), each production trace is deleted that many days after its last turn, and with " +
        "`off` every one already recorded is: from the next hourly pass after saving, the traces already past it go, except " +
        "those a taskset or a run holds. `evictableWorkload` says how many that is. " +
        "`ModelNotOffered` when no upstream serves its primary any more: make another pool member its primary first."
    })),
    HttpApiEndpoint.post("evictableWorkload", "/workloads/:workload/capture/evictable", {
      params: OfWorkload,
      payload: Capture.Change,
      success: Retention.Evictable,
      error: Workload.NotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "Count what a capture change would delete",
      description: "What saving the body to `setWorkload` would delete, saving nothing: how many of the workload's " +
        "production traces are past the window it would then have, and how many more a taskset or a run holds, " +
        "which are kept until they're removed from it."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org")
  .annotateMerge(OpenApi.annotations({
    title: "Capture",
    description: "What Measured Intelligence records of each workload's traffic, and which providers may serve it"
  }))
{}
