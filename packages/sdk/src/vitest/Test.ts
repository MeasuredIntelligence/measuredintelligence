/**
 * `measuredintelligence/evals/vitest`: Vitest's `test`, with a `scenario` for each test. A suite's tests report to the
 * run its project's setup opened (`measuredintelligence/evals/vitest/setup`), each attempt of a test one run of its
 * scenario, whose id is the test's file and full name. The project's config names the suite with `evals()` from
 * `measuredintelligence/evals/vitest/config`.
 *
 * ```ts
 * import { test } from "measuredintelligence/evals/vitest"
 *
 * test("over the limit", async ({ scenario }) => {
 *   const client = new OpenAI({ baseURL: process.env.MEASURED_GATEWAY_URL, defaultHeaders: scenario.headers })
 *   // … the agent runs …
 *   scenario.score("solved", 1, "Escalated as the policy requires.")
 * })
 * ```
 *
 * A test that passes reports `passed`, one that fails reports its errors, and a retried or repeated test reports each
 * attempt, as one more run of its scenario. Its scores are those its body gives, and those vitest-evals keeps in
 * `task.meta.eval`. Its reports are sent together while the file runs, and once it ends: a report Measured
 * Intelligence refused fails the file, naming its scenario.
 */
import { EvalHeader } from "@measuredintelligence/api/report"
import { Effect, Exit, Option, Schema, Scope } from "effect"
import { FetchHttpClient } from "effect/http"
import { inject, test as base } from "vitest"
import * as Ambral from "../Ambral.ts"
import * as Environment from "../Environment.ts"
import * as Fetch from "../Fetch.ts"
import { ReportError } from "../ReportError.ts"
import type * as Suite from "../Suite.ts"
import "./Provided.ts"
import * as Scores from "./Scores.ts"

/** A test's run of its scenario. */
export interface Scenario {
  /** The scenario's id: the test's file and full name, stable across runs. */
  readonly id: string
  /** The session this attempt's calls are recorded under. */
  readonly session: string
  /**
   * The headers every model call of the test's agent carries: as its client's default headers, or on each request.
   * A client built once, at module scope, is built with `fetch` from `measuredintelligence/evals` instead, which adds
   * them.
   */
  readonly headers: Readonly<Record<string, string>>
  /** Scores the scenario on reward `name`, from 0 (fails) to 1 (passes), with why. Again for a name replaces it. */
  // oxlint-disable-next-line ambral/no-undefined-in-signatures -- public API: a test scores without a reason
  readonly score: (name: string, score: number, reason?: string) => void
  /**
   * Sets the scenario's task, as verifiers' `TaskData` holds one: its prompt, what it expects, and any keys of the
   * suite's. A changed task is a new revision of the scenario, which the reads tell apart. Again replaces it.
   */
  readonly task: (task: { readonly [key: string]: Suite.Json }) => void
}

/** A run of a scenario, as the fixture reports it. */
interface Reporting {
  readonly session: string
  readonly headers: Readonly<Record<string, string>>
  readonly send: (result: Suite.Result) => Promise<void>
  readonly drop: () => void
}

/** How a file's tests report: their scenarios, and how many errors each test's earlier attempts saw. */
interface FileReporter {
  readonly scenario: (id: string) => Reporting
  readonly seen: Map<string, number>
}

const decodeHeader = Schema.decodeUnknownEffect(EvalHeader.EvalHeader)

/** The run the project's setup opened, which this file's tests report to. */
const joined = Effect.fnUntraced(function*() {
  const opened = inject("measuredEvalsRun")

  if (opened === undefined) {
    return yield* new ReportError({
      message: "No Measured Intelligence run was opened for this project: spread `evals({ workload: \"<workload>\", " +
        "taskset: \"<taskset>\" })`, from `measuredintelligence/evals/vitest/config`, into its Vitest config's `test`."
    })
  }

  const found = Environment.endpoint(process.env, { url: opened.url })

  if (Option.isNone(found)) return yield* new ReportError({ message: Environment.MISSING_KEY })
  const endpoint = found.value

  const header = yield* decodeHeader(opened).pipe(Effect.orDie)

  return yield* Ambral.join({ ...endpoint, header })
})

export const test = base.extend<{ $file: { measuredReporter: FileReporter }; $test: { scenario: Scenario } }>({
  // oxlint-disable-next-line no-empty-pattern -- Vitest reads a fixture's dependencies from this pattern, and has none.
  measuredReporter: [async ({}, use) => {
    const scope = Scope.makeUnsafe()

    const reporter = await Effect.runPromise(
      joined().pipe(
        Effect.provide(FetchHttpClient.layer),
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void))
      )
    )

    await use({
      scenario: (id) => {
        const scenario = Effect.runSync(reporter.scenario(id, Option.none()))

        return {
          session: scenario.session,
          headers: scenario.headers,
          send: (result) => Effect.runPromise(scenario.send(result)),
          drop: () => Effect.runSync(scenario.drop)
        }
      },
      seen: new Map()
    })

    await Effect.runPromise(reporter.flush.pipe(Effect.ensuring(Scope.close(scope, Exit.void))))
  }, { scope: "file" }],
  scenario: [async ({ measuredReporter, task }, use) => {
    const reporting = measuredReporter.scenario(task.fullName)
    const leave = Fetch.enter(reporting.headers)
    const scores = new Map<string, Scores.Given>()
    let scenarioTask: { readonly [key: string]: Suite.Json } | undefined

    await use({
      id: task.fullName,
      session: reporting.session,
      headers: reporting.headers,
      score: (name, score, reason) => {
        scores.set(name, { score, reason })
      },
      task: (given) => {
        scenarioTask = given
      }
    })

    leave()
    const errors = task.result?.errors ?? []
    const seen = measuredReporter.seen.get(task.id) ?? 0
    measuredReporter.seen.set(task.id, errors.length)
    const result = Scores.resultOf({ state: task.result?.state, errors, seen, meta: task.meta, scores })

    if (Option.isNone(result)) reporting.drop()
    else await reporting.send(scenarioTask === undefined ? result.value : { ...result.value, task: scenarioTask })
  }, { auto: true }]
})
