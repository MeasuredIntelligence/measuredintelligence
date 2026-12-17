import { Database, Errors, Ids, Labels, OfflineReport, ReportApi } from "@measuredintelligence/api/report"
import { Effect, Layer, Redacted } from "effect"
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
  type HttpServerRequest,
  type HttpServerResponse
} from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Reactivity } from "effect/reactivity"
import { SqlClient, Statement } from "effect/sql"

export const url = "http://fake.test"

export const haiku = Ids.ModelId.make("anthropic/claude-haiku-5-5")

export const plaintext = (n: number) => Redacted.make<string>(`ambral_fake_${n}`)

interface StoredRun {
  readonly id: Ids.RunId
  readonly taskset: { readonly workload: Ids.WorkloadName; readonly taskset: Ids.TasksetName }
  readonly model: Ids.ModelId
  readonly labels: Labels.Labels
  readonly source: "ci" | "local" | undefined
  readonly status: "open" | "completed"
  readonly reports: ReadonlyArray<OfflineReport.OfflineReport>
}

export interface FakePlatform {
  readonly httpClient: HttpClient.HttpClient
  readonly requests: ReadonlyArray<string>
  readonly run: (id: string) => StoredRun | undefined
}

interface RunEntry {
  readonly id: Ids.RunId
  readonly taskset: { readonly workload: Ids.WorkloadName; readonly taskset: Ids.TasksetName }
  readonly model: Ids.ModelId
  readonly labels: Labels.Labels
  readonly source: "ci" | "local" | undefined
  readonly key: string | undefined
  status: "open" | "completed"
  readonly openOpeners: Set<OfflineReport.OpenerId>
  readonly allOpeners: Set<OfflineReport.OpenerId>
  readonly sessions: Map<
    Ids.SessionId,
    { readonly scenario: Ids.ScenarioId; readonly trace: Ids.PublicId; readonly repeat: Ids.RepeatIndex }
  >
  readonly repeats: Map<Ids.ScenarioId, number>
  readonly reports: Array<OfflineReport.OfflineReport>
}

type WebHandler = (
  request: Parameters<typeof HttpServerRequest.fromWeb>[0]
) => Promise<ReturnType<typeof HttpServerResponse.toWeb>>

const inProcess = (handler: WebHandler, requests: Array<string>) => {
  const client = HttpClient.make((request, resolved) =>
    Effect.sync(() => requests.push(`${request.method} ${resolved.pathname}`)).pipe(
      Effect.andThen(HttpClientRequest.toWeb(request)),
      Effect.flatMap((web) => Effect.promise(() => handler(web))),
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      Effect.orDie
    )
  )

  return HttpClient.makeWith(
    (request: Effect.Effect<HttpClientRequest.HttpClientRequest, HttpClientError.HttpClientError>) =>
      client.postprocess(
        Effect.map(request, (sent) => HttpClientRequest.setUrl(sent, new URL(sent.url, url).href))
      ),
    client.preprocess
  )
}

export const platformed = Effect.gen(function*() {
  const validKey = Redacted.value(plaintext(1))

  const workloads = new Map<
    Ids.WorkloadName,
    { readonly primary: Ids.ModelId; readonly pool: ReadonlySet<Ids.ModelId> }
  >([
    [Ids.WorkloadName.make("support-agent"), { primary: haiku, pool: new Set([haiku]) }]
  ])

  const runs = new Map<string, RunEntry>()
  let traceSeq = 0

  const fakeSql = yield* SqlClient.make({
    acquirer: Effect.die(new Error("FakePlatform reads no database")),
    compiler: Statement.makeCompilerSqlite(),
    driver: "fake",
    spanAttributes: []
  }).pipe(Effect.provide(Reactivity.layer))

  const fakeCaller: ReportApi.Caller = {
    org: Ids.OrgId.make("org_fake"),
    keyId: Ids.ApiKeyId.make("key_fake")
  }

  const layerConnection = Layer.succeed(Database.Connection)(
    (httpEffect) => Effect.provideService(httpEffect, SqlClient.SqlClient, fakeSql)
  )

  const layerKeyHolder = Layer.succeed(ReportApi.KeyHolder)({
    bearer: Effect.fn("FakePlatform.KeyHolder")(function*(httpEffect, { credential }) {
      if (Redacted.value(credential) !== validKey) return yield* new Errors.Unauthorized()

      return yield* Effect.provideService(httpEffect, ReportApi.CurrentCaller, fakeCaller)
    })
  })

  const layerBodyLimit = Layer.succeed(ReportApi.BodyLimit)((httpEffect) => httpEffect)

  const RunsHandlers = HttpApiBuilder.group(
    ReportApi.Api,
    "runs",
    (handlers) =>
      handlers
        .handle(
          "open",
          Effect.fn("FakePlatform.runs.open")(function*({ payload }) {
            const labels = yield* Effect.fromResult(Labels.check(payload.labels ?? {}))

            const workload = workloads.get(payload.taskset.workload)

            if (workload === undefined) {
              return yield* new Errors.WorkloadNotFound({ workload: payload.taskset.workload })
            }

            const model = payload.model ?? workload.primary

            if (!workload.pool.has(model)) {
              return yield* new Errors.RunSubjectNotInPool({ workload: payload.taskset.workload, model })
            }

            const opener = OfflineReport.OpenerId.make(crypto.randomUUID())

            if (payload.key !== undefined) {
              const existing = [...runs.values()].find(
                (entry) =>
                  entry.key === payload.key &&
                  entry.taskset.workload === payload.taskset.workload &&
                  entry.taskset.taskset === payload.taskset.taskset &&
                  entry.model === model
              )

              if (existing !== undefined) {
                existing.openOpeners.add(opener)
                existing.allOpeners.add(opener)
                existing.status = "open"

                return { run: existing.id, model: existing.model, opener }
              }
            }

            const id = Ids.RunId.make(crypto.randomUUID())

            runs.set(id, {
              id,
              taskset: payload.taskset,
              model,
              labels,
              source: payload.source,
              key: payload.key,
              status: "open",
              openOpeners: new Set([opener]),
              allOpeners: new Set([opener]),
              sessions: new Map(),
              repeats: new Map(),
              reports: []
            })

            return { run: id, model, opener }
          })
        )
        .handle(
          "report",
          Effect.fn("FakePlatform.runs.report")(function*({ params: { run }, payload: { reports } }) {
            const entry = runs.get(run)

            if (entry === undefined) return yield* new Errors.RunNotFound({ run })

            if (entry.status !== "open") return yield* new OfflineReport.RunNotOpen({ run })

            const results: Array<OfflineReport.Reported["results"][number]> = []

            for (const report of reports) {
              const seen = entry.sessions.get(report.session)

              if (seen !== undefined) {
                if (seen.scenario === report.task.id) {
                  results.push({ session: report.session, trace: seen.trace, repeat: seen.repeat })
                } else {
                  results.push({
                    session: report.session,
                    code: OfflineReport.RefusalCode.make("session_taken"),
                    message:
                      `Session ${report.session} was already reported as scenario ${seen.scenario} of this run. ` +
                      "Each run of a scenario needs a session of its own."
                  })
                }

                continue
              }

              const nextRepeat = entry.repeats.get(report.task.id) ?? 0
              const repeat = Ids.RepeatIndex.make(nextRepeat)
              const trace = Ids.PublicId.make(`tr_${(++traceSeq).toString(16).padStart(16, "0")}`)

              entry.repeats.set(report.task.id, nextRepeat + 1)
              entry.sessions.set(report.session, { scenario: report.task.id, trace, repeat })
              entry.reports.push(report)
              results.push({ session: report.session, trace, repeat })
            }

            return { results }
          })
        )
        .handle(
          "close",
          Effect.fn("FakePlatform.runs.close")(function*({ params: { run }, payload: { opener } }) {
            const entry = runs.get(run)

            if (entry === undefined) return yield* new Errors.RunNotFound({ run })

            if (!entry.allOpeners.has(opener)) return yield* new OfflineReport.OpenerNotFound({ run, opener })

            entry.openOpeners.delete(opener)

            if (entry.openOpeners.size === 0) entry.status = "completed"

            return {}
          })
        )
  )

  const { dispose, handler } = HttpRouter.toWebHandler(
    HttpApiBuilder.layer(ReportApi.Api).pipe(
      Layer.provide(RunsHandlers),
      Layer.provide([layerKeyHolder, layerConnection, layerBodyLimit, HttpServer.layerServices])
    ),
    { disableLogger: true }
  )

  yield* Effect.addFinalizer(() => Effect.promise(dispose))

  const requests: Array<string> = []

  const platform: FakePlatform = {
    httpClient: inProcess(handler, requests),
    requests,
    run: (id) => {
      const entry = runs.get(id)

      return entry === undefined
        ? undefined
        : {
          id: entry.id,
          taskset: entry.taskset,
          model: entry.model,
          labels: entry.labels,
          source: entry.source,
          status: entry.status,
          reports: [...entry.reports]
        }
    }
  }

  return { platform }
})
