import { Env, ScoringCheck } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import { PromptId, TasksetId, TasksetName } from "../../Ids.ts"
import * as Originals from "../../Scoring/Originals.ts"
import * as Run from "../../Scoring/Run.ts"
import * as Taskset from "../../Scoring/Taskset.ts"
import * as TasksetListing from "../../Scoring/TasksetListing.ts"
import * as TasksetResults from "../../Scoring/TasksetResults.ts"
import * as TraceReading from "../../Trace/TraceReading.ts"
import * as Workload from "../../Workload/Workload.ts"
import { Connection } from "../Database.ts"
import { InOrg, OfWorkload } from "./Params.ts"

const OfTaskset = { ...OfWorkload, taskset: TasksetName }

const LISTED = "newest first (`sort=name` by name, each workload's in turn), a page at a time, with how many there " +
  "are (`total`). Each with how many tasks it holds, its scoring version, and how its runs went: its newest run not " +
  "marked `local` (`last`), as `GET /runs` lists it, and how many of its runs are marked `local` (`local`). Pass a " +
  "page's `next` as `cursor`, with the same `sort`, for the page after it (`TasksetListCursorNotFound` when it " +
  "names none)."

export class Tasksets extends HttpApiGroup.make("tasksets")
  .add(
    HttpApiEndpoint.post("create", "/workloads/:workload/tasksets", {
      params: OfWorkload,
      payload: Taskset.CreateInput,
      success: Taskset.Replay,
      error: [
        Workload.NotFound,
        Taskset.NameTaken,
        TraceReading.NotFound,
        TraceReading.BranchNotFound,
        Taskset.Unscorable,
        Taskset.Superseded
      ]
    }).annotateMerge(OpenApi.annotations({
      summary: "Create a replay taskset",
      description:
        "Of the workload's recorded traces, each `tr_…` (its latest branch) or `tr_…:<node>`. The branches " +
        "are fixed when it is created, and the set never changes afterwards. Answers with the taskset and its " +
        "tasks. An offline taskset is created by the first run a suite opens of it, through the report API."
    })),
    HttpApiEndpoint.get("listAll", "/tasksets", {
      params: InOrg.fields,
      query: { ...TasksetListing.Query.fields, cursor: Schema.optional(TasksetId) },
      success: TasksetListing.Page,
      error: Taskset.ListCursorNotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "List the org's tasksets",
      description: `Every workload's, ${LISTED}`
    })),
    HttpApiEndpoint.get("list", "/workloads/:workload/tasksets", {
      params: OfWorkload,
      query: { ...TasksetListing.Query.fields, cursor: Schema.optional(TasksetId) },
      success: TasksetListing.Page,
      error: [Workload.NotFound, Taskset.ListCursorNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List a workload's tasksets",
      description: `The workload's, ${LISTED}`
    })),
    HttpApiEndpoint.get("get", "/workloads/:workload/tasksets/:taskset", {
      params: OfTaskset,
      success: Taskset.Taskset,
      error: [Workload.NotFound, Taskset.NotFound]
    }),
    HttpApiEndpoint.get("tasks", "/workloads/:workload/tasksets/:taskset/tasks", {
      params: OfTaskset,
      query: { cursor: Schema.optional(Taskset.TaskCursor) },
      success: Taskset.Tasks,
      error: [Workload.NotFound, Taskset.NotFound, Taskset.CursorNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List a taskset's tasks",
      description: "A page at a time, with how many it holds: a replay taskset's traces' branches, in the order " +
        "they were picked; an offline taskset's scenarios, by id, each with the revision of its task it was last " +
        "reported at. Pass a page's `next` as `cursor` for the page after it (`TasksetCursorNotFound` when it names " +
        "no task of the taskset)."
    })),
    HttpApiEndpoint.get("results", "/workloads/:workload/tasksets/:taskset/results", {
      params: OfTaskset,
      query: { ...TasksetResults.Query.fields, cursor: Schema.optional(Taskset.TaskCursor) },
      success: TasksetResults.Results,
      error: [
        Workload.NotFound,
        Taskset.NotFound,
        TasksetResults.FilterNotApplicable,
        Run.NotFound,
        Run.SubjectNotFound,
        TasksetResults.TooLarge,
        Taskset.CursorNotFound
      ]
    }).annotateMerge(OpenApi.annotations({
      summary: "Line a taskset's runs up, by run or by model",
      description: "Its runs side by side, a column each, and its tasks a row each: an offline taskset's scenarios, " +
        "or a replay taskset's traces' branches. `by=run`: its runs on one model (`model`, by default the first " +
        "subject of the newest run the filters admit), the newest `last` (12 at most) or the `runs` named, oldest " +
        "first. `by=model`: each model's newest completed run the filters admit, the cheapest 6 by price (what its " +
        "cheapest upstream charges per million output tokens, then input ones), or the `models` named. `label`, " +
        "`since` and `source` filter the runs; `source` by default leaves out runs marked `local` and counts them " +
        "(`left.local`), keeping a run that said nothing. Each column: its run, how many tasks and repeats it ran and " +
        "how many passed and failed by its suite's verdict, their scores, each check's, the same counts over the " +
        "tasks every column ran at one revision (`common`), and what an offline run's sessions cost per scenario. " +
        "Each row's cell in each column: its repeats, how many passed and failed, the mean score, the revision of " +
        "the task it ran, and a mark where it was added, changed or removed against the column before. Rows are a " +
        "page at a time, the fewest passes first (`sort`); pass a page's `next` as `cursor`, with the same filters, " +
        "for the page after it (`TasksetCursorNotFound` when it names no row). A read whose columns hold more than " +
        "250,000 trials together is `TasksetResultsTooLarge`: show fewer runs, or a `scenario` prefix. A filter the " +
        "read doesn't take is `TasksetResultsFilterNotApplicable`; a named run the taskset hasn't is `RunNotFound`, " +
        "and one with no subject of `model` `RunSubjectNotFound`."
    })),
    HttpApiEndpoint.get("prompts", "/workloads/:workload/tasksets/:taskset/prompts", {
      params: OfTaskset,
      query: { cursor: Schema.optional(PromptId) },
      success: Originals.Page,
      error: [Workload.NotFound, Taskset.NotFound, Taskset.NotReplay, Originals.CursorNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List the original prompts the taskset's traces open with",
      description: "Each system message a member's path starts from, by its `pr_…` id (`message_hash`'s first 16 " +
        "hex digits), the most traces first, a page at a time with how many there are (pass a page's `next` as " +
        "`cursor` for the page after it): how many members open with it, and the first line of its first text " +
        "part, with `parts`, how many content parts it has, when it has parts rather than one text. `none` counts " +
        "the members whose paths start with no system message. Read any of them whole by its id, as a put prompt is. " +
        "An offline taskset holds no traces to open with one (`TasksetNotReplay`)."
    })),
    HttpApiEndpoint.get("getScoring", "/workloads/:workload/tasksets/:taskset/scoring", {
      params: OfTaskset,
      success: Taskset.Scoring,
      error: [Workload.NotFound, Taskset.NotFound, Taskset.NotScored]
    }).annotateMerge(OpenApi.annotations({
      summary: "Read the taskset's scoring config",
      description: "Its newest version, whole: every key a client may leave out holds its default. " +
        "`TasksetNotScored` until one is saved."
    })),
    HttpApiEndpoint.put("putScoring", "/workloads/:workload/tasksets/:taskset/scoring", {
      params: OfTaskset,
      payload: Env.EnvConfig,
      success: Taskset.Scoring,
      error: [Workload.NotFound, Taskset.NotFound, ScoringCheck.Invalid]
    }).annotateMerge(OpenApi.annotations({
      summary: "Save the taskset's scoring config",
      description: "As the next version; earlier results keep the version they ran under. A body that doesn't " +
        "decode as a config is a 400 like any other body's. Every model its judges call must be in the catalog, and " +
        "every tool it names must be one a task in the taskset calls, or, in a judge's or criteria group's `turns` " +
        "with `on: reply`, one a task offers the agent; otherwise it is `ScoringInvalid`, with an issue at each " +
        "model's or tool's path. A run checks the config it scores under the same way when it starts, the " +
        "taskset's saved config included."
    })),
    HttpApiEndpoint.post("checkScoring", "/workloads/:workload/tasksets/:taskset/scoring/check", {
      params: OfTaskset,
      payload: Env.EnvConfig,
      success: Env.EnvConfig,
      error: [Workload.NotFound, Taskset.NotFound, ScoringCheck.Invalid]
    }).annotateMerge(OpenApi.annotations({
      summary: "Check a scoring config for the taskset",
      description: "As saving it checks it, without saving it. Answers with the config whole: every key a client " +
        "may leave out holds its default."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org")
  .annotateMerge(OpenApi.annotations({
    title: "Tasksets",
    description: "A workload's named sets of tasks: replay tasksets, frozen, hand-picked selections of its recorded " +
      "traces to score models on, each with its own versioned scoring config; and offline tasksets, a suite's " +
      "scenarios, which the suite runs and scores itself and reports"
  }))
{}
