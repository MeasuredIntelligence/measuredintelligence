/**
 * What a suite's process says of the run it opens, from its environment, where its code doesn't say: the report API
 * and the org's key, the model the run is served, the key its processes share it by, and where it ran. Pure: the caller
 * hands it the environment.
 */
import { Option, Redacted } from "effect"
import type { Endpoint } from "./Ambral.ts"

/** Where the report API is served when `MEASURED_URL` (or legacy `AMBRAL_URL`) names nowhere else. */
const DEFAULT_URL = "https://measured.dev"

/** A process's environment, as `process.env` holds it. */
export type Variables = Readonly<Record<string, string | undefined>>

/** What the suite's code says of its run, each overriding the environment. */
export interface Given {
  readonly model?: string | undefined
  readonly key?: string | undefined
  readonly source?: string | undefined
}

/** What the run is opened with. No key means one of the process's own. */
export interface Chosen {
  readonly model: string | undefined
  readonly key: string | undefined
  readonly source: string
}

/** `name`'s value in `variables`, or none when it is unset or empty. */
const variable = (variables: Variables, name: string): Option.Option<string> =>
  Option.filter(Option.fromUndefinedOr(variables[name]), (value) => value !== "")

/** `MEASURED_<suffix>`, falling back to legacy `AMBRAL_<suffix>`. */
const setting = (variables: Variables, suffix: string): Option.Option<string> =>
  Option.orElse(variable(variables, `MEASURED_${suffix}`), () => variable(variables, `AMBRAL_${suffix}`))

/**
 * Each CI's id for the workflow run a job is part of, by the variable that says it runs there: every job of one
 * workflow run shares it, and a re-run of failed jobs on GitHub Actions is a new attempt, so a new run. GitLab and
 * Buildkite keep their pipeline's or build's id when a job is retried, so a retry reports into the same run.
 */
const ciKeys: ReadonlyArray<(variables: Variables) => Option.Option<string>> = [
  (variables) =>
    Option.map(
      variable(variables, "GITHUB_RUN_ID"),
      (id) => `github/${id}/${Option.getOrElse(variable(variables, "GITHUB_RUN_ATTEMPT"), () => "1")}`
    ),
  (variables) => Option.map(variable(variables, "CI_PIPELINE_ID"), (id) => `gitlab/${id}`),
  (variables) => Option.map(variable(variables, "CIRCLE_WORKFLOW_ID"), (id) => `circleci/${id}`),
  (variables) => Option.map(variable(variables, "BUILDKITE_BUILD_ID"), (id) => `buildkite/${id}`)
]

/**
 * Whether `variables` say the process runs on a CI: `CI` set to anything but `0` or `false`, as every CI above sets
 * it. Jenkins and Azure Pipelines don't set it, so their runs read as local unless `MEASURED_EVAL_SOURCE` says.
 */
const onCi = (variables: Variables): boolean => {
  return Option.exists(variable(variables, "CI"), (ci) => ci.toLowerCase() !== "0" && ci.toLowerCase() !== "false")
}

/**
 * What a run is opened with, as `given` says, then as `variables` say: `MEASURED_EVAL_MODEL`; `MEASURED_EVAL_KEY`, or
 * the CI's id for the workflow run; `MEASURED_EVAL_SOURCE`, or `ci` on a CI and `local` elsewhere. Legacy `AMBRAL_*`
 * variables are accepted as fallbacks.
 */
export const choose = (variables: Variables, given: Given): Chosen => ({
  model: given.model ?? Option.getOrUndefined(setting(variables, "EVAL_MODEL")),
  key: given.key ?? Option.getOrUndefined(
    Option.orElse(
      setting(variables, "EVAL_KEY"),
      () => Option.firstSomeOf(ciKeys.map((keyOf) => keyOf(variables)))
    )
  ),
  source: given.source ??
    Option.getOrElse(setting(variables, "EVAL_SOURCE"), () => onCi(variables) ? "ci" : "local")
})

/**
 * The report API and the org's key, as `given` says, then as `variables` say: `MEASURED_URL`, or
 * `https://measured.dev`, and `MEASURED_API_KEY` (each falling back to `AMBRAL_*`). None without a key.
 */
export const endpoint = (
  variables: Variables,
  given: { readonly apiKey?: string | undefined; readonly url?: string | undefined }
): Option.Option<Endpoint> => {
  const apiKey = given.apiKey === ""
    ? Option.none()
    : Option.orElse(Option.fromUndefinedOr(given.apiKey), () => setting(variables, "API_KEY"))

  return Option.map(apiKey, (key) => ({
    apiKey: Redacted.make(key),
    url: given.url ?? Option.getOrElse(setting(variables, "URL"), () => DEFAULT_URL)
  }))
}

/** Why a run can't be opened or reported to without {@link endpoint}. */
export const MISSING_KEY = "Set MEASURED_API_KEY to the org's API key, the one its agent calls the Gateway with."
