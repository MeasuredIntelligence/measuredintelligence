import { EvalHeader, Ids, OfflineReport, ReportApi, Wire } from "@measuredintelligence/api/report"
import { Console, Effect, Match, Option, type Redacted, Schema, SchemaIssue, type Scope } from "effect"
import type { HttpClient } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { createHash } from "node:crypto"
import * as Queue from "./Queue.ts"
import { ReportError } from "./ReportError.ts"
import type * as Suite from "./Suite.ts"

export interface Endpoint {
  readonly apiKey: Redacted.Redacted<string>
  readonly url: string
}

export interface Options extends Suite.Opening, Endpoint {}

export interface Joining extends Endpoint {
  readonly header: EvalHeader.EvalHeader
}

interface Scenario {
  readonly id: string
  readonly session: string
  readonly headers: Readonly<Record<string, string>>
  readonly report: (result: Suite.Result) => Effect.Effect<void, ReportError>
  readonly send: (result: Suite.Result) => Effect.Effect<void, ReportError>
  readonly drop: Effect.Effect<void>
}

export interface Reporter {
  readonly scenario: (id: string, options: Option.Option<Suite.ScenarioOptions>) => Effect.Effect<Scenario, ReportError>
  readonly flush: Effect.Effect<void, ReportError>
}

export interface Run extends Reporter {
  readonly id: string
  readonly model: string
  readonly close: Effect.Effect<void, ReportError>
}

type Client = HttpApiClient.ForApi<typeof ReportApi.Api>

type Refusal = Effect.Error<ReturnType<Client["runs"]["open" | "report" | "close"]>>

const sentenceOf = (refusal: Refusal): string =>
  Match.valueTags(refusal, {
    Unauthorized: () =>
      "Measured Intelligence refused the API key: set MEASURED_API_KEY to a live key of the org (`measured keys list` " +
      "lists them).",
    ServiceUnavailable: () => "Measured Intelligence couldn't be reached just now. Run the suite again.",
    TooManyAttempts: ({ retryAfter }) =>
      `Measured Intelligence is taking too many requests from here: wait ${retryAfter} seconds.`,
    WorkloadNotFound: ({ workload }) =>
      `The org has no workload ${workload}: create it with \`measured workloads create ${workload} --model <model>\`.`,
    RunSubjectNotInPool: ({ model, workload }) =>
      `${model} isn't in ${workload}'s pool: add it with \`measured workloads pool add ${workload} ${model}\`, or ` +
      "name a model the pool has.",
    OfflineTasksetIsReplay: ({ taskset }) =>
      `${taskset.workload}/${taskset.taskset} is a replay taskset, of recorded traces: name another taskset for the ` +
      "suite.",
    LabelsTooMany: ({ ceiling, count }) => `A run carries at most ${ceiling} labels; ${count} were given.`,
    RunNotFound: ({ run }) => `Measured Intelligence has no run ${run} in the key's org.`,
    OfflineRunNotOpen: ({ run }) => `Run ${run} is closed: it takes no more reports.`,
    OfflineRunOpenerNotFound: ({ opener, run }) => `Run ${run} has no opener ${opener}: close it as its open answered.`,
    OfflineRequestTooLarge: ({ limit }) => `A request to Measured Intelligence holds at most ${limit} bytes.`,
    HttpClientError: (error) => `Measured Intelligence couldn't be reached: ${error.message}`,
    SchemaError: (error) => `Measured Intelligence answered what this SDK can't read: ${error.message}`
  })

const answerOf = (refusal: Effect.Error<ReturnType<Client["runs"]["report"]>>): Queue.Answer =>
  Match.valueTags(refusal, {
    TooManyAttempts: ({ retryAfter }) => Queue.Answer.Busy({ retryAfter }),
    ServiceUnavailable: (error) => Queue.Answer.Failed({ error: refused(error) }),
    HttpClientError: (error) => Queue.Answer.Failed({ error: refused(error) }),
    Unauthorized: (error) => Queue.Answer.Refused({ error: refused(error) }),
    RunNotFound: (error) => Queue.Answer.Refused({ error: refused(error) }),
    OfflineRunNotOpen: (error) => Queue.Answer.Refused({ error: refused(error) }),
    OfflineRequestTooLarge: (error) => Queue.Answer.Refused({ error: refused(error) }),
    SchemaError: (error) => Queue.Answer.Refused({ error: refused(error) })
  })

const decodeOpen = Schema.decodeUnknownEffect(OfflineReport.Open)

const decodeReport = Schema.decodeUnknownEffect(OfflineReport.OfflineReport)

const encodeHeader = Schema.encodeEffect(EvalHeader.Header)

const refused = (refusal: Refusal) => new ReportError({ message: sentenceOf(refusal) })

const misfit = (what: string) => (error: Schema.SchemaError) =>
  new ReportError({ message: `${what}: ${SchemaIssue.makeFormatterDefault()(error.issue)}` })

type Waits = (refusal: Refusal, attempt: number) => Option.Option<number>

const waits = (retryTransient: boolean): Waits => (refusal, attempt) =>
  Match.valueTags(refusal, {
    TooManyAttempts: ({ retryAfter }) => Option.some(retryAfter * 1000),
    ServiceUnavailable: () => retryTransient ? Option.some(Queue.backoff(attempt)) : Option.none(),
    HttpClientError: () => retryTransient ? Option.some(Queue.backoff(attempt)) : Option.none(),
    Unauthorized: () => Option.none(),
    WorkloadNotFound: () => Option.none(),
    RunSubjectNotInPool: () => Option.none(),
    OfflineTasksetIsReplay: () => Option.none(),
    LabelsTooMany: () => Option.none(),
    RunNotFound: () => Option.none(),
    OfflineRunNotOpen: () => Option.none(),
    OfflineRunOpenerNotFound: () => Option.none(),
    OfflineRequestTooLarge: () => Option.none(),
    SchemaError: () => Option.none()
  })

const busy: Waits = waits(false)

const unsure: Waits = waits(true)

const patiently = <A, R>(call: Effect.Effect<A, Refusal, R>, waits: Waits): Effect.Effect<A, Refusal, R> => {
  const attempt = (n: number): Effect.Effect<A, Refusal, R> =>
    Effect.catch(call, (refusal) => {
      const wait = n < Queue.MAX_ATTEMPTS ? waits(refusal, n) : Option.none()

      return Option.match(wait, {
        onNone: () => Effect.fail(refusal),
        onSome: (millis) => Effect.andThen(Effect.sleep(millis), attempt(n + 1))
      })
    })

  return attempt(1)
}

const digestOf = (task: Readonly<Record<string, Suite.Json>>): string =>
  createHash("sha256").update(JSON.stringify(task)).digest("hex")

const decodeSession = Schema.decodeUnknownEffect(Ids.SessionId)

const clientOf = (endpoint: Endpoint) =>
  HttpApiClient.make(ReportApi.Api, { baseUrl: endpoint.url }).pipe(
    Effect.provide(ReportApi.layerClient(endpoint.apiKey))
  )

interface Tally {
  readonly stored: number
  readonly missing: ReadonlyArray<string>
}

const reporting = Effect.fnUntraced(function*(client: Client, header: EvalHeader.EvalHeader) {
  const encoded = yield* encodeHeader(header).pipe(Effect.orDie)

  const queue = yield* Queue.make((reports) =>
    client.runs.report({ params: { run: header.run }, payload: { reports } }).pipe(
      Effect.map(({ results }) => Queue.Answer.Answered({ results })),
      Effect.catch((refusal) => Effect.succeed(answerOf(refusal)))
    )
  )

  const handedOut = new Map<string, { readonly id: string; readonly stored?: Effect.Effect<void, ReportError> }>()
  const stored = new Map<string, string>()

  const scenario = Effect.fn("Ambral.scenario")(function*(id: string, given: Option.Option<Suite.ScenarioOptions>) {
    const options = Option.getOrUndefined(given)

    const session = options?.session === undefined
      ? Ids.SessionId.make(crypto.randomUUID())
      : yield* decodeSession(options.session).pipe(
        Effect.mapError(misfit(`Scenario ${id}'s session, ${options.session}, isn't a session id`))
      )

    handedOut.set(session, { id })

    const send = Effect.fn("Ambral.send")(function*(result: Suite.Result) {
      const task = { ...result.task, id }
      const digest = digestOf(task)

      const report = yield* decodeReport(Wire.compact({
        session,
        task: stored.get(id) === digest ? { id } : task,
        passed: result.passed,
        rewards: result.rewards ?? {},
        metrics: result.metrics,
        reasons: result.reasons,
        judgeCalls: result.judgeCalls,
        errors: result.errors
      })).pipe(Effect.mapError(misfit(`Scenario ${id}'s report doesn't fit`)))

      const queued = yield* queue.offer(report)
      const wait = Effect.tap(queued, () => Effect.sync(() => stored.set(id, digest)))
      handedOut.set(session, { id, stored: wait })

      return wait
    })

    return {
      id,
      session,
      headers: { [EvalHeader.NAME]: encoded, "x-session-id": session },
      report: (result) => Effect.flatten(send(result)),
      send: (result) => Effect.asVoid(send(result)),
      drop: Effect.sync(() => {
        handedOut.delete(session)
      })
    } satisfies Scenario
  })

  const tally: Effect.Effect<Tally> = Effect.gen(function*() {
    const missing: Array<string> = []
    let count = 0

    for (const { id, stored: wait } of handedOut.values()) {
      if (wait === undefined) {
        missing.push(`Scenario ${id} was never reported.`)
        continue
      }

      const refusal = yield* Effect.match(wait, { onSuccess: () => undefined, onFailure: ({ message }) => message })

      if (refusal === undefined) count++
      else missing.push(refusal)
    }

    return { stored: count, missing }
  })

  return { scenario, drain: queue.drain, tally }
})

const complete = (tally: Tally): Effect.Effect<void, ReportError> =>
  tally.missing.length === 0 ? Effect.void : Effect.fail(
    new ReportError({
      message: `Measured Intelligence has no result for ${tally.missing.length} of the scenarios this process ran:\n` +
        [...new Set(tally.missing)].map((line) => `- ${line}`).join("\n")
    })
  )

export const join = Effect.fn("Ambral.join")(
  function*(joining: Joining): Effect.fn.Return<Reporter, never, HttpClient.HttpClient | Scope.Scope> {
    const client = yield* clientOf(joining)
    const { drain, scenario, tally } = yield* reporting(client, joining.header)

    return { scenario, flush: Effect.andThen(drain, Effect.flatMap(tally, complete)) }
  }
)

export const open = Effect.fn("Ambral.open")(
  function*(options: Options): Effect.fn.Return<Run, ReportError, HttpClient.HttpClient | Scope.Scope> {
    const client = yield* clientOf(options)

    const input = yield* decodeOpen(Wire.compact({
      taskset: `${options.workload}/${options.taskset}`,
      model: options.model,
      labels: options.labels,
      key: options.key,
      source: options.source
    })).pipe(Effect.mapError(misfit("openRun's options don't fit")))

    const opened = yield* patiently(client.runs.open({ payload: input }), busy).pipe(Effect.mapError(refused))
    const header = { run: opened.run, workload: input.taskset.workload, model: opened.model }
    const { drain, scenario, tally } = yield* reporting(client, header)

    const close = yield* Effect.cached(Effect.gen(function*() {
      yield* drain
      const reported = yield* tally
      yield* patiently(client.runs.close({ params: { run: opened.run }, payload: { opener: opened.opener } }), unsure)
        .pipe(Effect.mapError(refused))
      yield* Console.log(
        `Measured Intelligence: closed run ${opened.run}` +
          (reported.stored === 0
            ? ""
            : `, with ${reported.stored} result${reported.stored === 1 ? "" : "s"} from here`) +
          `. Read it with \`measured runs show ${opened.run}\`.`
      )
      yield* complete(reported)
    }))

    return {
      id: opened.run,
      model: opened.model,
      scenario,
      flush: Effect.andThen(drain, Effect.flatMap(tally, complete)),
      close
    }
  }
)
