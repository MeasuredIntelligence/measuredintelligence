/**
 * `measuredintelligence/evals`: reports a suite's scenarios to Measured Intelligence. A suite opens a run
 * ({@link openRun}), hands each scenario's agent its headers, so the Gateway serves the run's model and records the
 * agent's calls as the run's, reports what it scored, and closes the run, which then reads with
 * `measured runs show <run>`.
 *
 * ```ts
 * const run = await openRun({ workload: "support-agent", taskset: "refunds-scenarios", model: "haiku-5-5" })
 * const scenario = run.scenario("refunds/over-the-limit")
 * const client = new OpenAI({ baseURL: process.env.MEASURED_GATEWAY_URL, defaultHeaders: scenario.headers })
 * // … the agent runs, sending model "measured/auto": the headers name the run's workload, which serves the run's model …
 * await scenario.report({ passed: false, rewards: { solved: { score: 0 } }, reasons: { solved: "…" } })
 * await run.close()
 * ```
 *
 * A scenario's headers reach its agent three ways: as its model client's default headers (above), on each request, or
 * through {@link fetch}, for a client built once at module scope, which adds the headers of the scenario whose
 * `run(fn)` the call is made within:
 *
 * ```ts
 * const client = new OpenAI({ baseURL: process.env.MEASURED_GATEWAY_URL, fetch }) // once, at module scope
 * await scenario.run(() => agent(client, "Refund invoice inv_123"))
 * ```
 *
 * A Vitest suite reports with `measuredintelligence/evals/vitest` instead, which opens and closes the run itself.
 *
 * Promises and plain objects only. Every failure rejects with an `Error` whose message says what to do.
 */
import { Effect, Exit, Option, Scope } from "effect"
import { FetchHttpClient } from "effect/http"
import * as Ambral from "./Ambral.ts"
import * as Environment from "./Environment.ts"
import * as Fetch from "./Fetch.ts"
import { ReportError } from "./ReportError.ts"
import type * as Suite from "./Suite.ts"

export { fetch } from "./Fetch.ts"

export type { Json, Result as ScenarioResult, Reward } from "./Suite.ts"

/**
 * What opening a run takes: what the suite names, and, when the environment doesn't say, the key and address.
 *
 * - `model`: `MEASURED_EVAL_MODEL` when left out.
 * - `key`: `MEASURED_EVAL_KEY`, or on GitHub Actions, GitLab, CircleCI or Buildkite the id of the workflow run the job
 *   is part of, so a CI's jobs share one run, or else one of this open's own. A retried job on GitLab or Buildkite
 *   keeps that id, so it reports into the same run: set `MEASURED_EVAL_KEY` to tell its attempts apart. A fixed
 *   `MEASURED_EVAL_KEY` opens the same run every time, again once it completed: make it unique per invocation.
 * - `source`: `MEASURED_EVAL_SOURCE`, or `ci` when `CI` is set (to anything but `0` or `false`), and `local` otherwise.
 *   Jenkins and Azure Pipelines don't set `CI`: there set `MEASURED_EVAL_SOURCE=ci`, and `MEASURED_EVAL_KEY` to the
 *   pipeline's run id so its jobs share one run.
 */
export interface OpenOptions extends Suite.Opening {
  /** The org's API key, the one its agent calls the Gateway with. Left out, `MEASURED_API_KEY`. */
  readonly apiKey?: string
  /** Where Measured Intelligence is served. Left out, `MEASURED_URL`, or `https://measured.dev`. */
  readonly url?: string
}

/** One run of a scenario. */
export interface Scenario {
  /** The scenario's id in the suite, stable across runs. */
  readonly id: string
  /** The session its calls are recorded under: the agent's own, when it was given one, or one minted for it. */
  readonly session: string
  /** The headers every model call of the scenario's agent carries: the run's, and its session. */
  readonly headers: Readonly<Record<string, string>>
  /**
   * Runs `fn` as this scenario: each call `fetch` from `measuredintelligence/evals` makes within it, in `fn` and in
   * every async call it makes, carries the scenario's headers. Answers what `fn` answers. Two scenarios' `run`s at
   * once each see their own.
   */
  readonly run: <A>(fn: () => A) => A
  /**
   * Reports the scenario's result; resolves once Measured Intelligence stored it. Reports are sent together, about
   * once a second, so it may take that long. A task this process already sent unchanged for the scenario goes as its
   * id alone, which takes the revision the run last stored for it: in a run shared by several processes, that may be
   * one another process sent.
   */
  readonly report: (result: Suite.Result) => Promise<void>
}

/** An open offline run. */
export interface Run {
  readonly id: string
  /** The model the run's agent is served. */
  readonly model: string
  /**
   * A run of scenario `id`, with headers of its own. Its session is one minted for it, or `options.session`, the
   * agent's own session id, for an agent that names its sessions: 8 to 128 letters, digits, `_` or `-`. Throws when it
   * isn't one.
   */
  // oxlint-disable-next-line ambral/no-undefined-in-signatures -- public API: a suite calls it without options
  readonly scenario: (id: string, options?: Suite.ScenarioOptions) => Scenario
  /**
   * Sends the reports left, closes the run for this process, and prints its id and how to read it. A run several
   * processes share completes once each has closed it; one that never closes (it crashed) leaves the run open. Rejects,
   * naming them, when a scenario this process ran has no result: its report was refused, or never sent. Called again,
   * it answers as it did the first time; a report after it rejects.
   */
  readonly close: () => Promise<void>
}

/** Opens an offline run, as `options` say. Rejects when the key is missing, or Measured Intelligence refuses the run. */
export const openRun = async (options: OpenOptions): Promise<Run> => {
  const found = Environment.endpoint(process.env, options)

  if (Option.isNone(found)) throw new ReportError({ message: Environment.MISSING_KEY })
  const endpoint = found.value

  const chosen = Environment.choose(process.env, options)
  const scope = Scope.makeUnsafe()

  const run = await Effect.runPromise(
    Ambral.open({
      ...endpoint,
      workload: options.workload,
      taskset: options.taskset,
      model: chosen.model,
      labels: options.labels,
      key: chosen.key ?? crypto.randomUUID(),
      source: chosen.source
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Scope.provide(scope),
      Effect.onError(() => Scope.close(scope, Exit.void))
    )
  )

  return {
    id: run.id,
    model: run.model,
    scenario: (id, scenarioOptions) => {
      const scenario = Effect.runSync(run.scenario(id, Option.fromUndefinedOr(scenarioOptions)))

      return {
        id,
        session: scenario.session,
        headers: scenario.headers,
        run: (fn) => Fetch.within(scenario.headers, fn),
        report: (result) => Effect.runPromise(scenario.report(result))
      }
    },
    close: () => Effect.runPromise(run.close.pipe(Effect.ensuring(Scope.close(scope, Exit.void))))
  }
}
