import { OfflineReport } from "@measuredintelligence/api/report"
import { Clock, Data, Deferred, Effect, Latch, Ref, Schema } from "effect"
import { ReportError } from "./ReportError.ts"

const INTERVAL = 1000

export const MAX_ATTEMPTS = 5

export interface Waiting {
  readonly sizes: ReadonlyArray<number>
  readonly sentAt: number | undefined
  readonly until: number | undefined
  readonly closing: boolean
}

export type Plan = Data.TaggedEnum<{
  Idle: {}
  Wait: { readonly until: number }
  Send: { readonly count: number }
}>

export const Plan = Data.taggedEnum<Plan>()

export const requestBytes = (sizes: ReadonlyArray<number>): number =>
  sizes.reduce((sum, size) => sum + size + 1, `{"reports":[]}`.length)

const fitting = (sizes: ReadonlyArray<number>): number => {
  let count = 0

  while (
    count < Math.min(sizes.length, OfflineReport.MAX_REPORTS) &&
    requestBytes(sizes.slice(0, count + 1)) <= OfflineReport.MAX_REQUEST_BYTES
  ) {
    count++
  }

  return Math.max(count, 1)
}

export const plan = (waiting: Waiting, now: number): Plan => {
  const { closing, sentAt, sizes, until } = waiting

  if (sizes.length === 0) return Plan.Idle()

  if (until !== undefined && now < until) return Plan.Wait({ until })

  const count = fitting(sizes)
  const full = count < sizes.length || count === OfflineReport.MAX_REPORTS

  if (full || closing || sentAt === undefined || now >= sentAt + INTERVAL) return Plan.Send({ count })

  return Plan.Wait({ until: sentAt + INTERVAL })
}

export const backoff = (attempt: number): number => INTERVAL * 2 ** (attempt - 1)

export type Result = OfflineReport.Reported["results"][number]

export type Answer = Data.TaggedEnum<{
  Answered: { readonly results: ReadonlyArray<Result> }
  Busy: { readonly retryAfter: number }
  Failed: { readonly error: ReportError }
  Refused: { readonly error: ReportError }
}>

export const Answer = Data.taggedEnum<Answer>()

const isRefused = Schema.is(OfflineReport.Refused)

const encodeReport = Schema.encodeSync(OfflineReport.OfflineReport)

interface Entry {
  readonly report: OfflineReport.OfflineReport
  readonly size: number
  readonly done: Deferred.Deferred<void, ReportError>
}

interface State {
  readonly queued: ReadonlyArray<Entry>
  readonly sending: ReadonlyArray<Entry>
  readonly sentAt: number | undefined
  readonly until: number | undefined
  readonly closing: boolean
  readonly attempts: number
}

interface Queue {
  readonly offer: (
    report: OfflineReport.OfflineReport
  ) => Effect.Effect<Effect.Effect<void, ReportError>, ReportError>
  readonly drain: Effect.Effect<void>
}

export const make = Effect.fnUntraced(function*<R>(
  send: (reports: ReadonlyArray<OfflineReport.OfflineReport>) => Effect.Effect<Answer, never, R>
) {
  const state = yield* Ref.make<State>({
    queued: [],
    sending: [],
    sentAt: undefined,
    until: undefined,
    closing: false,
    attempts: 0
  })

  const changed = yield* Latch.make(false)

  const giveUp = (entries: ReadonlyArray<Entry>, error: ReportError) =>
    Effect.forEach(entries, ({ done }) => Deferred.fail(done, error), { discard: true })

  const settle = (entries: ReadonlyArray<Entry>, results: ReadonlyArray<Result>) =>
    Effect.forEach(entries, ({ done, report }, index) => {
      const result = results[index]

      if (result === undefined) {
        return Deferred.fail(
          done,
          new ReportError({ message: `Ambral answered no result for scenario ${report.task.id}.` })
        )
      }

      return isRefused(result)
        ? Deferred.fail(done, new ReportError({ message: `Scenario ${report.task.id}: ${result.message}` }))
        : Deferred.succeed(done, undefined)
    }, { discard: true })

  const sendFirst = Effect.fnUntraced(function*(count: number, now: number) {
    const { queued } = yield* Ref.get(state)
    const batch = queued.slice(0, count)
    yield* Ref.update(state, (s) => ({ ...s, queued: s.queued.slice(count), sending: batch, sentAt: now }))

    const answer = yield* send(batch.map(({ report }) => report)).pipe(
      Effect.catchDefect((defect) =>
        Effect.succeed(
          Answer.Refused({ error: new ReportError({ message: `The SDK failed to send: ${String(defect)}` }) })
        )
      )
    )

    const at = now

    const requeue = (until: number, attempts: number) =>
      Ref.update(state, (s) => ({ ...s, queued: [...batch, ...s.queued], sending: [], until, attempts }))

    const done = (attempts: number) => Ref.update(state, (s) => ({ ...s, sending: [], until: undefined, attempts }))

    yield* Answer.$match(answer, {
      Answered: ({ results }) => Effect.andThen(settle(batch, results), done(0)),
      Busy: ({ retryAfter }) => requeue(at + retryAfter * 1000, 0),
      Failed: ({ error }) =>
        Effect.gen(function*() {
          const attempts = (yield* Ref.get(state)).attempts + 1

          if (attempts < MAX_ATTEMPTS) return yield* requeue(at + backoff(attempts), attempts)

          yield* giveUp(batch, error)
          yield* done(0)
        }),
      Refused: ({ error }) => Effect.andThen(giveUp(batch, error), done(0))
    })
  })

  const step = Effect.gen(function*() {
    yield* changed.close
    const now = yield* Clock.currentTimeMillis
    const { closing, queued, sentAt, until } = yield* Ref.get(state)

    yield* Plan.$match(plan({ sizes: queued.map(({ size }) => size), sentAt, until, closing }, now), {
      Idle: () => changed.await,
      Wait: ({ until: at }) => Effect.raceFirst(Effect.sleep(at - now), changed.await),
      Send: ({ count }) => sendFirst(count, now)
    })
  })

  yield* Effect.forkScoped(Effect.forever(step))

  const offer = Effect.fnUntraced(function*(report: OfflineReport.OfflineReport) {
    const size = new TextEncoder().encode(JSON.stringify(encodeReport(report))).length

    if (requestBytes([size]) > OfflineReport.MAX_REQUEST_BYTES) {
      return yield* new ReportError({
        message:
          `Scenario ${report.task.id}'s report is ${size} bytes as JSON, and a request to Ambral holds at most ` +
          `${OfflineReport.MAX_REQUEST_BYTES}: report less of its task or its judge calls.`
      })
    }

    const done = yield* Deferred.make<void, ReportError>()

    const closing = yield* Ref.modify(
      state,
      (s) => s.closing ? [true, s] : [false, { ...s, queued: [...s.queued, { report, size, done }] }]
    )

    if (closing) {
      return yield* new ReportError({
        message: `Scenario ${report.task.id} was reported after its run's close() began: report each scenario first.`
      })
    }

    yield* changed.open

    return Deferred.await(done)
  })

  const drain = Effect.gen(function*() {
    const { queued, sending } = yield* Ref.updateAndGet(state, (s) => ({ ...s, closing: true }))
    yield* changed.open
    yield* Effect.forEach([...sending, ...queued], ({ done }) => Effect.ignore(Deferred.await(done)), { discard: true })
  })

  return { offer, drain } satisfies Queue
})
