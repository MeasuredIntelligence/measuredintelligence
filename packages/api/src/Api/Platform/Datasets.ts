import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import * as Dataset from "../../Dataset/Dataset.ts"
import { RunNotFound, WorkloadNotFound } from "../../Errors.ts"
import { DatasetName } from "../../Ids.ts"
import * as OfflineRun from "../../Scoring/OfflineRun.ts"
import * as Run from "../../Scoring/Run.ts"
import * as Taskset from "../../Scoring/Taskset.ts"
import * as TraceReading from "../../Trace/TraceReading.ts"
import { Connection } from "../Database.ts"
import { InOrg, OfWorkload } from "./Params.ts"

const OfDataset = { ...OfWorkload, dataset: DatasetName }

const OfExample = { ...OfDataset, example: Dataset.ExampleId }

const OfVersion = { ...OfDataset, version: Dataset.VersionParam }

const sourceErrors = [
  WorkloadNotFound,
  RunNotFound,
  Run.NotReplay,
  OfflineRun.NotOffline,
  Run.CheckNotFound,
  Run.SubjectNotFound,
  Run.ReplyNotFound,
  OfflineRun.ReplyNotFound,
  TraceReading.NotFound,
  TraceReading.BranchNotFound,
  Dataset.SubjectRequired,
  Dataset.PreviewCursorNotFound
] as const

export class Datasets extends HttpApiGroup.make("datasets")
  .add(
    HttpApiEndpoint.post("create", "/workloads/:workload/datasets", {
      params: OfWorkload,
      payload: Dataset.CreateInput,
      success: Dataset.Dataset,
      error: [WorkloadNotFound, Dataset.NameTaken]
    }).annotateMerge(OpenApi.annotations({
      summary: "Create a dataset",
      description: "Creates an empty dataset under the workload."
    })),
    HttpApiEndpoint.get("list", "/datasets", {
      params: InOrg.fields,
      query: Dataset.Query.fields,
      success: Dataset.Page,
      error: [WorkloadNotFound, Dataset.CursorNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List datasets",
      description: "Lists the org's datasets, optionally narrowed to one workload."
    })),
    HttpApiEndpoint.get("get", "/workloads/:workload/datasets/:dataset", {
      params: OfDataset,
      success: Dataset.Summary,
      error: [WorkloadNotFound, Dataset.NotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Read a dataset summary",
      description: "Returns dataset metadata, live example counts per split, and the latest pinned version number."
    })),
    HttpApiEndpoint.delete("remove", "/workloads/:workload/datasets/:dataset", {
      params: OfDataset,
      success: Schema.Void,
      error: [WorkloadNotFound, Dataset.NotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Delete a dataset",
      description: "Deletes the dataset, its examples, revisions, and versions, queueing encrypted bodies for removal."
    })),
    HttpApiEndpoint.post("preview", "/workloads/:workload/datasets/preview", {
      params: OfWorkload,
      payload: Dataset.SelectInput,
      success: Dataset.PreviewPage,
      error: [...sourceErrors]
    }).annotateMerge(OpenApi.annotations({
      summary: "Preview candidate dataset examples",
      description:
        "Selects candidate training examples from a replay run, replay reply, recorded trace, or offline run without " +
        "creating or modifying a dataset. Applies optional patch and split validation. Follow `next` even on empty pages."
    })),
    HttpApiEndpoint.post("add", "/workloads/:workload/datasets/:dataset/add", {
      params: OfDataset,
      payload: Dataset.SelectInput,
      success: Dataset.Addition,
      error: [Dataset.NotFound, Dataset.SourceGone, ...sourceErrors]
    }).annotateMerge(OpenApi.annotations({
      summary: "Add examples from workspace recordings or replays",
      description: "Saves validated candidate examples into the dataset as encrypted revisions."
    })),
    HttpApiEndpoint.post("importRows", "/workloads/:workload/datasets/:dataset/import", {
      params: OfDataset,
      payload: Dataset.ImportInput,
      success: Dataset.Addition,
      error: [WorkloadNotFound, Dataset.NotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Import examples from JSONL rows",
      description:
        "Validates and optionally saves up to 50 native or example input rows. Set `preview: true` to validate without saving."
    })),
    HttpApiEndpoint.get("examples", "/workloads/:workload/datasets/:dataset/examples", {
      params: OfDataset,
      query: Dataset.ExamplesQuery.fields,
      success: Dataset.ExamplePage,
      error: [WorkloadNotFound, Dataset.NotFound, Dataset.VersionNotFound, Dataset.ExampleNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List dataset examples",
      description: "Lists example metadata without decrypting bodies. Pass `version` to inspect a pinned version."
    })),
    HttpApiEndpoint.get("show", "/workloads/:workload/datasets/:dataset/examples/:example", {
      params: OfExample,
      query: { version: Schema.optionalKey(Dataset.VersionParam) },
      success: Dataset.ExampleDetail,
      error: [WorkloadNotFound, Dataset.NotFound, Dataset.VersionNotFound, Dataset.ExampleNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Read one dataset example",
      description: "Decrypts and returns the example's full conversation, revision, and origin."
    })),
    HttpApiEndpoint.put("edit", "/workloads/:workload/datasets/:dataset/examples/:example", {
      params: OfExample,
      payload: Dataset.EditInput,
      success: Dataset.Outcome,
      error: [WorkloadNotFound, Dataset.NotFound, Dataset.ExampleNotFound, Dataset.RevisionStale, Dataset.SourceGone]
    }).annotateMerge(OpenApi.annotations({
      summary: "Edit a dataset example",
      description: "Creates a new revision from a patch or replacement, requiring the current revision id."
    })),
    HttpApiEndpoint.delete("removeExample", "/workloads/:workload/datasets/:dataset/examples/:example", {
      params: OfExample,
      success: Schema.Void,
      error: [WorkloadNotFound, Dataset.NotFound, Dataset.ExampleNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Remove an example from the live dataset",
      description: "Removes the example from the working dataset without altering previously pinned versions."
    })),
    HttpApiEndpoint.post("check", "/workloads/:workload/datasets/:dataset/check", {
      params: OfDataset,
      payload: Dataset.CheckInput,
      success: Dataset.Check.CheckReport,
      error: [WorkloadNotFound, Dataset.NotFound, Dataset.VersionNotFound, Taskset.NotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Check dataset composition, warnings and holdout overlap",
      description: "Evaluates split balance, tool/schema warnings, and overlap with org tasksets."
    })),
    HttpApiEndpoint.post("createVersion", "/workloads/:workload/datasets/:dataset/versions", {
      params: OfDataset,
      payload: Dataset.VersionInput,
      success: Dataset.VersionSnapshot,
      error: [WorkloadNotFound, Dataset.NotFound, Taskset.NotFound, Dataset.OverlapFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Pin a dataset version",
      description: "Checks protected holdouts and pins the current live revisions into a numbered snapshot."
    })),
    HttpApiEndpoint.get("listVersions", "/workloads/:workload/datasets/:dataset/versions", {
      params: OfDataset,
      query: { cursor: Schema.optionalKey(Dataset.VersionParam) },
      success: Dataset.VersionPage,
      error: [WorkloadNotFound, Dataset.NotFound, Dataset.VersionNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "List pinned dataset versions",
      description: "Lists saved versions of the dataset, newest first."
    })),
    HttpApiEndpoint.get("getVersion", "/workloads/:workload/datasets/:dataset/versions/:version", {
      params: OfVersion,
      success: Dataset.VersionSnapshot,
      error: [WorkloadNotFound, Dataset.NotFound, Dataset.VersionNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Read a pinned dataset version",
      description: "Returns a pinned version's digest, counts, checks, protected tasksets, and erasures."
    })),
    HttpApiEndpoint.get("diffVersions", "/workloads/:workload/datasets/:dataset/versions/:version/diff", {
      params: OfVersion,
      query: { to: Schema.optionalKey(Dataset.VersionParam) },
      success: Dataset.VersionDiff,
      error: [WorkloadNotFound, Dataset.NotFound, Dataset.VersionNotFound]
    }).annotateMerge(OpenApi.annotations({
      summary: "Diff two dataset versions or a version against live",
      description: "Compares a pinned version with another version, or with the live working set when `to` is omitted."
    })),
    HttpApiEndpoint.post("exportPage", "/workloads/:workload/datasets/:dataset/versions/:version/export", {
      params: OfVersion,
      payload: Dataset.ExportInput,
      success: Dataset.ExportPage,
      error: [
        WorkloadNotFound,
        Dataset.NotFound,
        Dataset.VersionNotFound,
        Dataset.VersionChanged,
        Dataset.ExampleNotFound
      ]
    }).annotateMerge(OpenApi.annotations({
      summary: "Export one page of canonical dataset rows",
      description: "Decrypts and returns a page of canonical native dataset rows for a pinned version."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org")
  .annotateMerge(OpenApi.annotations({
    title: "Datasets",
    description: "SFT training datasets curated from replays, traces, offline runs, and JSONL"
  }))
{}
