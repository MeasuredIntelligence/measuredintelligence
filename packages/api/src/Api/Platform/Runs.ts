import { ScoringCheck } from "@measuredintelligence/evals-core/schemas"
import { Schema, Struct } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import { RunId, SessionId } from "../../Ids.ts"
import * as Inference from "../../Inference/Inference.ts"
import * as Labels from "../../Label/Labels.ts"
import * as Model from "../../Model/Model.ts"
import * as Route from "../../Route/Route.ts"
import * as OfflineRun from "../../Scoring/OfflineRun.ts"
import * as Prompt from "../../Scoring/Prompt.ts"
import * as Run from "../../Scoring/Run.ts"
import * as Taskset from "../../Scoring/Taskset.ts"
import * as Trials from "../../Scoring/Trials.ts"
import * as TraceReading from "../../Trace/TraceReading.ts"
import * as TraceRecording from "../../Trace/TraceRecording.ts"
import * as Workload from "../../Workload/Workload.ts"
import { Connection } from "../Database.ts"
import { InOrg } from "./Params.ts"

const ZdrUnavailable = Route.ZdrUnavailable.pipe(HttpApiSchema.status(412))

export class Runs extends HttpApiGroup.make("runs")
  .add(
    HttpApiEndpoint.post("create", "/", {
      params: InOrg.fields,
      payload: Run.CreateInput,
      success: Run.Run,
      error: [
        Workload.NotFound,
        Taskset.NotFound,
        Taskset.NotReplay,
        Run.SubjectNotInPool,
        Run.ScoringMissing,
        Run.NothingToScore,
        Run.TaskTooLong,
        ScoringCheck.Invalid,
        Model.NotOffered,
        ZdrUnavailable,
        Inference.KeyRequired.pipe(HttpApiSchema.status(409)),
        Inference.OutOfCredit.pipe(HttpApiSchema.status(409)),
        Prompt.NotFound,
        Run.ReplacesNeeded,
        Run.ReplacesInvalid,
        Labels.TooMany
      ]
    }).annotateMerge(OpenApi.annotations({
      summary: "Start a score run",
      description: "Of a replay taskset, `<workload>/<taskset>` (`TasksetNotReplay` for an offline one, which its " +
        "suite runs), for its `subjects`: `production`, the replies its traces " +
        "recorded, and models of the workload's pool (`RunSubjectNotInPool` when one isn't), whose replies are " +
        "judged. A model may be asked under one of the org's prompts, `{ model, prompt }` (`PromptNotFound` when the " +
        "org has put none by that id): it is sent in place of the system prompt each task opens with, or in front " +
        "of a task that has none, and the judges still see the task's own. A run with such a subject replaces one " +
        "original, a system prompt the taskset's traces open with, and scores every subject, production included, " +
        "only on the traces that open with it: the only one there is, or `replaces` when they open with several " +
        "(`RunReplacesNeeded`, which lists them, with how much of each the run's prompts keep, and `closest` when " +
        "they clearly keep the most of one). `replaces` names one only such a run can replace (`RunReplacesInvalid`). " +
        "Production alone needs a config with criteria groups, which are all that score it " +
        "(`RunNothingToScore`). Answers with the run as started: " +
        "`running`, with its trials enqueued. It scores under its own `scoring` when sent, and otherwise under the " +
        "taskset's current config; a taskset with none needs one sent (`RunScoringMissing`). That config, its own " +
        "or the taskset's, is checked as saving it would be (`ScoringInvalid`). So is the length of each task's session: a taskset with " +
        "tasks too long to replay is `RunTaskTooLong`, which names each, by its trace and node, with its length and " +
        "the most a task may be. Every model the run calls must still be listed, and the org's routing must send " +
        "it to an upstream that serves it (`ModelNotOffered`), and the org must be able to pay for it. A workload " +
        "that uses zero-retention inference sends its run's calls, its judges' included, only to providers that keep " +
        "nothing of a call, so a model none of them serves is `ZdrUnavailable`. `labels` " +
        "more than a run carries are `LabelsTooMany`, naming how many it may."
    })),
    HttpApiEndpoint.get("list", "/", {
      params: InOrg.fields,
      query: { ...Run.Filter.fields, cursor: Schema.optional(RunId) },
      success: Run.Page,
      error: [Workload.NotFound, Taskset.NotFound, Run.CursorNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List the org's score runs",
      description: "Newest first (`sort=oldest` for oldest first), a page at a time, with how many the filters keep " +
        "(`total`, exact up to 10,000): every run, or those of a workload, or of a taskset (`<workload>/<taskset>`). " +
        "`label=k=v` keeps those labelled `k` with value `v`, and `label=k` those labelled `k` with any value; " +
        "repeated, each must hold. `status`, `source`, `kind`, `model` and `since` narrow them further. Each run comes " +
        "with how far it got and how it went: a completed replay run's best candidate against the serving model, an " +
        "offline run's pass count and its model's scores. Pass a page's `next` as `cursor`, with the same filters, for " +
        "the page after it."
    })),
    HttpApiEndpoint.get("get", "/:run", {
      params: { ...InOrg.fields, run: RunId },
      success: OfflineRun.AnyReadout,
      error: Run.NotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "Read a score run",
      description: "As it stands, by its `kind`. A replay run: its status, how many of its trials have a result, " +
        "what they found per subject (its points, scores and what its replies cost), each trial that failed, and " +
        "what its judge calls cost. An offline run: how many scenarios and runs of them its suite reported, how many " +
        "passed and failed by the suite's own verdict, their scores, each reward's with how many runs it scored " +
        "below 1 and the reason for its lowest score; whether its suite is wired as it should be (`wiring`: how many " +
        "of its trials have their recorded session, how many sessions carried its header and were never reported, " +
        "how many were served another model, and how many of its scenario ids are new to its suite); what its " +
        "workload's sessions cost; and each other workload its scenarios called."
    })),
    HttpApiEndpoint.post("cancel", "/:run/cancel", {
      params: { ...InOrg.fields, run: RunId },
      success: Run.Run,
      error: [Run.NotFound, Run.NotReplay, Run.NotRunning]
    }).annotateMerge(OpenApi.annotations({
      summary: "Cancel a score run",
      description:
        "Stops a `running` run: answers it `cancelled`, and its trials not yet scoring are skipped. A trial " +
        "already scoring is stopped within seconds, its model calls cut off; one that finished first keeps its " +
        "result. A run already cancelled answers as it is; one that completed or failed is `RunNotRunning`. An " +
        "offline run, which its suite runs and closes, is `RunNotReplay`."
    })),
    HttpApiEndpoint.post("cancelSubject", "/:run/subjects/cancel", {
      params: { ...InOrg.fields, run: RunId },
      payload: Run.CancelSubjectInput,
      success: Run.Run,
      error: [Run.NotFound, Run.NotReplay, Run.NotRunning, Run.SubjectNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Cancel one subject of a score run",
      description: "Stops a `running` run scoring one of its subjects, which it lists in `cancelledSubjects`, and " +
        "answers the run (`RunSubjectNotFound` when it doesn't score the subject). The subject's trials not yet " +
        "scoring are skipped, and those already scoring are stopped within seconds, their model calls cut off; one " +
        "that finished first keeps its result. The other subjects carry on, and the run completes once they finish: " +
        "at once when they already have. Cancelling the last subject not cancelled cancels the whole run instead. " +
        "A subject already cancelled answers the run as it is; a run that ended is `RunNotRunning`, and an offline " +
        "run `RunNotReplay`."
    })),
    HttpApiEndpoint.post("resume", "/:run/resume", {
      params: { ...InOrg.fields, run: RunId },
      payload: Run.ResumeInput,
      success: Run.Run,
      error: [
        Run.NotFound,
        Run.NotReplay,
        Run.NotCancelled,
        Run.NotResumable,
        Run.BudgetTooLow,
        Model.NotOffered,
        ZdrUnavailable,
        Inference.KeyRequired.pipe(HttpApiSchema.status(409)),
        Inference.OutOfCredit.pipe(HttpApiSchema.status(409))
      ]
    }).annotateMerge(OpenApi.annotations({
      summary: "Resume a cancelled score run",
      description: "Moves a `cancelled` run back to `running` (`RunNotCancelled` otherwise), whether someone or its " +
        "budget cancelled it, and answers it so: its unfinished trials are scored, and those that finished keep " +
        "their results. It scores as it started, under the same config, and its cancelled subjects stay cancelled. " +
        "`budget` replaces its budget, which it otherwise keeps; it must be more than the run's `spent` " +
        "(`RunBudgetTooLow`), or the run's next call would cancel it again. A run with no trial left completes at " +
        "once. A run cancelled before cancels kept a run's unfinished trials is `RunNotResumable`. Every model it " +
        "still calls must still be listed, and the org's routing must send it to an upstream that serves it " +
        "(`ModelNotOffered`), and the org must be able to pay for it, under the inference its workload uses now " +
        "(`ZdrUnavailable`, as for a new run). An offline run is `RunNotReplay`."
    })),
    HttpApiEndpoint.post("rescore", "/:run/rescore", {
      params: { ...InOrg.fields, run: RunId },
      payload: Run.RescoreInput,
      success: Run.Run,
      error: [
        Run.NotFound,
        Run.NotReplay,
        Run.SourceNotCompleted,
        Run.PointsNotCovered,
        Run.ScoringMissing,
        Run.NothingToScore,
        Run.TaskTooLong,
        ScoringCheck.Invalid,
        Model.NotOffered,
        ZdrUnavailable,
        Inference.KeyRequired.pipe(HttpApiSchema.status(409)),
        Inference.OutOfCredit.pipe(HttpApiSchema.status(409))
      ]
    }).annotateMerge(OpenApi.annotations({
      summary: "Rescore a score run",
      description: "Starts a run that judges a `completed` run's replies again (`RunSourceNotCompleted` otherwise): " +
        "of its taskset, for its subjects, under `scoring` when sent and otherwise the taskset's current config " +
        "(`RunScoringMissing` when it has none). No subject is asked for a reply, so only its judges are paid for: " +
        "each must still be listed, and the org's routing must send each to an upstream that serves it " +
        "(`ModelNotOffered`), and the org must be able to pay for them, under its workload's inference " +
        "(`ZdrUnavailable`, as for a new run); each subject's " +
        "`cost.replies` is what the rescored run paid for its replies. Its points must be among the rescored run's " +
        "(`RunPointsNotCovered`): under the same `tools`, `take` `last`, then `sample` by its `k`, then `all`, each " +
        "covering those before it; a run that took `all` also covers `tools` that match only turns its own matched. " +
        "Answers with the run as started, which names the run it rescores in `rescores`. Its config " +
        "(`ScoringInvalid`) and the length of each task's session (`RunTaskTooLong`) are checked as a new run's are. " +
        "An offline run, which its suite scored, is `RunNotReplay`."
    })),
    HttpApiEndpoint.get("verdicts", "/:run/verdicts", {
      params: { ...InOrg.fields, run: RunId },
      query: Run.VerdictFilter.mapFields(
        Struct.assign({
          scenario: OfflineRun.VerdictFilter.fields.scenario,
          failed: OfflineRun.VerdictFilter.fields.failed,
          cursor: Schema.optional(Trials.Id)
        }),
        { unsafePreserveChecks: true }
      ),
      success: Schema.Union([Run.VerdictPage, OfflineRun.VerdictPage]),
      error: [
        Run.NotFound,
        Run.CheckNotFound,
        Run.VerdictNotFound,
        Run.SubjectNotFound,
        Run.TraceNotFound,
        Run.VerdictCursorNotFound,
        OfflineRun.FilterNotApplicable,
        OfflineRun.PassedNotReported,
        OfflineRun.CheckNotReported
      ]
    }).annotateMerge(OpenApi.annotations({
      summary: "List a score run's verdicts",
      description: "Each check's result on each reply, and on each whole trace, of the trials that didn't fail, with " +
        "the judge's verdict and reason where a judge answered: a page at a time, by trace, then subject, then point. " +
        "Filtered by `check`, `verdict` (one its judges can answer), `subject` (with `prompt`, the candidate asked " +
        "under that prompt) and `trace` (`tr_…`, or a branch, " +
        "`tr_…:<node>`), each of which must be one the run has, and by `below`, a score from 0 to 1: only those " +
        "that scored below it, a check that scored nothing (n/a) left out; and by `disagreed` (`true`): only those " +
        "whose judge was asked twice (`askTwice`) and whose calls disagreed (`agreed.gave` below `agreed.of`). A page " +
        "ends after a bounded number of results, " +
        "however few verdicts matched: pass its `next` as `cursor`, with the same filters, for the page after it. Its " +
        "`total` counts the results its verdicts are read from, those of `subject` and `trace` when given. " +
        "An offline run's (`OfflineRunVerdictPage`): each reward its suite reported of each run of a scenario, with " +
        "the reason it gave, by scenario, then repeat, then check, filtered by `check`, `below`, `scenario` (an id's " +
        "start) and `failed` (`true`: runs its suite said failed; `OfflineRunPassedNotReported` when it gave no " +
        "verdict), a `check` none of its reports scored being `OfflineRunCheckNotReported`; a page holds every verdict of a bounded number of runs, and is full or the last. A filter only the " +
        "other kind of run has is `RunFilterNotApplicable`."
    })),
    HttpApiEndpoint.get("traces", "/:run/traces", {
      params: { ...InOrg.fields, run: RunId },
      query: { cursor: Schema.optional(TraceRecording.PublicId), scenario: Schema.optional(OfflineRun.ScenarioPrefix) },
      success: Schema.Union([Run.TracePage, OfflineRun.RepeatPage]),
      error: [Run.NotFound, Run.TraceNotFound, OfflineRun.FilterNotApplicable]
    }).annotateMerge(OpenApi.annotations({
      summary: "List the traces of a score run",
      description: "Each trace the run has a finished trial of, read as `GET /runs/:run/traces/:trace` reads one, in " +
        "the order its taskset lists them: a run that replaces an original prompt lists only the traces under it. A " +
        "page at a time, with how many it scored (`total`): pass its `next` as `cursor` for the page after it " +
        "(`RunTraceNotFound` when the cursor names no trace the run scored). Each page names its run's `kind`. An offline run's (`OfflineRunRepeatPage`): each run of a scenario its suite " +
        "reported, by scenario then repeat, with the trace its session's calls are recorded under, those of " +
        "scenarios whose id starts with `scenario` when it is sent (`RunFilterNotApplicable` for a replay run)."
    })),
    HttpApiEndpoint.get("trace", "/:run/traces/:trace", {
      params: { ...InOrg.fields, run: RunId, trace: TraceReading.Ref },
      success: Schema.Union([Run.TraceDetail, OfflineRun.RepeatDetail]),
      error: [Run.NotFound, Run.TraceNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Read one trace of a score run",
      description:
        "Every trial of it, `tr_…`, or of one branch of it, `tr_…:<node>`: at each point, what led up to it, the baseline's reply, and each subject's " +
        "reply with the model call that made it and every check of it, each judge's whole call included (the " +
        "prompt it was sent and its reply); and each trial's checks of the whole trace, and its errors. Of an " +
        "offline run (`OfflineRunRepeatDetail`), the run of a scenario recorded under the trace: the task it ran, " +
        "each reward its suite reported with its reason, its metrics, errors and judge calls, its session's " +
        "conversation once its calls reached Measured Intelligence (the branch `tr_…:<node>` names, or every one), and its " +
        "session's traces under other workloads."
    })),
    HttpApiEndpoint.get("unreported", "/:run/unreported", {
      params: { ...InOrg.fields, run: RunId },
      query: { cursor: Schema.optional(SessionId) },
      success: OfflineRun.UnreportedPage,
      error: [Run.NotFound, OfflineRun.NotOffline]
    }).annotateMerge(OpenApi.annotations({
      summary: "List an offline run's sessions that made calls but have no result",
      description:
        "Each session whose calls carried the run's `x-measured-eval` header, under any workload, that none " +
        "of its suite's reports named, with its trace under each workload: a page at a time, by session id, from " +
        "the one after `cursor`. A replay run is refused (`RunNotOffline`): Measured Intelligence scores its trials itself, so each " +
        "has a result."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org/runs")
  .annotateMerge(OpenApi.annotations({
    title: "Runs",
    description: "Score runs: a taskset scored for its subjects, and what they found"
  }))
{}
