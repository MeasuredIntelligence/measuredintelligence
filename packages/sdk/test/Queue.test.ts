import { describe, expect, it } from "@effect/vitest"
import { OfflineReport } from "@measuredintelligence/api/report"
import { Clock, Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import * as Queue from "../src/Queue.ts"
import { ReportError } from "../src/ReportError.ts"

const waiting = (more: Partial<Queue.Waiting>): Queue.Waiting => ({
  sizes: [100],
  sentAt: undefined,
  until: undefined,
  closing: false,
  ...more
})

describe("Queue.plan", () => {
  it("does nothing while nothing is queued, and sends at once what is queued when nothing went in the last second", () => {
    expect(Queue.plan(waiting({ sizes: [] }), 5_000)).toEqual(Queue.Plan.Idle())
    expect(Queue.plan(waiting({ sizes: [100, 200] }), 5_000)).toEqual(Queue.Plan.Send({ count: 2 }))
    expect(Queue.plan(waiting({ sentAt: 3_000 }), 5_000)).toEqual(Queue.Plan.Send({ count: 1 }))
  })

  it("waits out the second after a request, unless a full request waits or the run is closing", () => {
    expect(Queue.plan(waiting({ sentAt: 4_500 }), 5_000)).toEqual(Queue.Plan.Wait({ until: 5_500 }))
    expect(Queue.plan(waiting({ sentAt: 4_500, closing: true }), 5_000)).toEqual(Queue.Plan.Send({ count: 1 }))

    const full = Array.from({ length: OfflineReport.MAX_REPORTS }, () => 100)
    expect(Queue.plan(waiting({ sizes: full, sentAt: 4_500 }), 5_000)).toEqual(Queue.Plan.Send({ count: 100 }))
    expect(Queue.plan(waiting({ sizes: [...full, 100], sentAt: 4_500 }), 5_000)).toEqual(
      Queue.Plan.Send({ count: 100 })
    )
  })

  it("sends no more of the queue than a request's bytes hold", () => {
    const half = Math.floor(OfflineReport.MAX_REQUEST_BYTES / 2)
    expect(Queue.plan(waiting({ sizes: [half, half, half], sentAt: 4_500 }), 5_000)).toEqual(
      Queue.Plan.Send({ count: 1 })
    )
    expect(Queue.requestBytes([half])).toBeLessThanOrEqual(OfflineReport.MAX_REQUEST_BYTES)
    expect(Queue.requestBytes([half, half])).toBeGreaterThan(OfflineReport.MAX_REQUEST_BYTES)
  })

  it("waits until the report API's ask, even when closing", () => {
    expect(Queue.plan(waiting({ until: 9_000, closing: true }), 5_000)).toEqual(Queue.Plan.Wait({ until: 9_000 }))
    expect(Queue.plan(waiting({ until: 9_000 }), 9_000)).toEqual(Queue.Plan.Send({ count: 1 }))
  })
})

const reportOf = (scenario: string): OfflineReport.OfflineReport =>
  Schema.decodeUnknownSync(OfflineReport.OfflineReport)({
    session: `dummy-session-${scenario.replaceAll("/", "-")}`,
    task: { id: scenario },
    rewards: { solved: { score: 1 } }
  })

const stored = (reports: ReadonlyArray<OfflineReport.OfflineReport>) =>
  Queue.Answer.Answered(
    Schema.decodeUnknownSync(OfflineReport.Reported)({
      results: reports.map(({ session }) => ({ session, trace: "tr_0123456789abcdef", repeat: 0 }))
    })
  )

const queued = (answers: Array<(reports: ReadonlyArray<OfflineReport.OfflineReport>) => Queue.Answer> = []) =>
  Effect.gen(function*() {
    const sent: Array<{ readonly at: number; readonly scenarios: ReadonlyArray<string> }> = []

    const queue = yield* Queue.make((reports) =>
      Effect.gen(function*() {
        sent.push({ at: yield* Clock.currentTimeMillis, scenarios: reports.map(({ task }) => task.id) })

        return (answers.shift() ?? stored)(reports)
      })
    )

    const untilSent = (count: number) =>
      Effect.gen(function*() {
        while (sent.length < count) yield* Effect.yieldNow
      })

    return { queue, sent, untilSent }
  })

describe("Queue.make", () => {
  it.effect("sends the first report at once, then what queued meanwhile a second after it, in one request", () =>
    Effect.gen(function*() {
      const { queue, sent } = yield* queued()
      yield* yield* queue.offer(reportOf("a"))
      const b = yield* queue.offer(reportOf("b"))
      const c = yield* queue.offer(reportOf("c"))

      yield* TestClock.adjust(1_000)
      yield* b
      yield* c
      expect(sent).toEqual([{ at: 0, scenarios: ["a"] }, { at: 1_000, scenarios: ["b", "c"] }])
    }).pipe(Effect.scoped))

  it.effect("sends 100 reports at once, without waiting out the second", () =>
    Effect.gen(function*() {
      const { queue, sent } = yield* queued()
      yield* yield* queue.offer(reportOf("first"))

      const many = yield* Effect.forEach(
        Array.from({ length: OfflineReport.MAX_REPORTS + 1 }, (_, n) => reportOf(`many/${n}`)),
        queue.offer
      )

      yield* Effect.forEach(many.slice(0, OfflineReport.MAX_REPORTS), (stored) => stored)
      expect(sent.map(({ at, scenarios }) => [at, scenarios.length])).toEqual([[0, 1], [0, 100]])

      yield* TestClock.adjust(1_000)
      yield* Effect.forEach(many, (stored) => stored)
      expect(sent.map(({ at, scenarios }) => [at, scenarios.length])).toEqual([
        [0, 1],
        [0, 100],
        [1_000, 1]
      ])
    }).pipe(Effect.scoped))

  it.effect("waits a 429's retryAfter, then sends the same reports again", () =>
    Effect.gen(function*() {
      const { queue, sent, untilSent } = yield* queued([() => Queue.Answer.Busy({ retryAfter: 10 })])
      const offered = yield* queue.offer(reportOf("busy"))
      yield* untilSent(1)

      yield* TestClock.adjust(9_999)
      expect(sent).toEqual([{ at: 0, scenarios: ["busy"] }])

      yield* TestClock.adjust(1)
      yield* offered
      expect(sent).toEqual([{ at: 0, scenarios: ["busy"] }, { at: 10_000, scenarios: ["busy"] }])
    }).pipe(Effect.scoped))

  it.effect("sends a request that failed on the way again after a backoff, and gives its reports up after the last try", () =>
    Effect.gen(function*() {
      const failed = () => Queue.Answer.Failed({ error: new ReportError({ message: "Ambral couldn't be reached." }) })
      const { queue, sent, untilSent } = yield* queued(Array.from({ length: Queue.MAX_ATTEMPTS }, () => failed))
      const offered = yield* queue.offer(reportOf("unreachable"))

      for (let attempt = 1; attempt < Queue.MAX_ATTEMPTS; attempt++) {
        yield* untilSent(attempt)
        yield* TestClock.adjust(Queue.backoff(attempt))
      }

      expect((yield* Effect.flip(offered)).message).toBe("Ambral couldn't be reached.")

      const gaps = sent.slice(1).map(({ at }, n) => at - sent[n]!.at)
      expect(gaps.length).toBeGreaterThan(1)
      expect(gaps.slice(1).map((gap, n) => gap / gaps[n]!)).toEqual(gaps.slice(1).map(() => 2))
    }).pipe(Effect.scoped))

  it.effect("fails a report the API refused with its sentence, and stores the rest of its request", () =>
    Effect.gen(function*() {
      const { queue } = yield* queued([(reports) =>
        Queue.Answer.Answered({
          results: [
            { session: reports[0]!.session, code: OfflineReport.RefusalCode.make("dummy_refusal"), message: "No." },
            ...stored(reports.slice(1)).results
          ]
        })])

      const refused = yield* queue.offer(reportOf("refused"))
      const kept = yield* queue.offer(reportOf("kept"))

      expect((yield* Effect.flip(refused)).message).toBe("Scenario refused: No.")
      yield* TestClock.adjust(1_000)
      expect(yield* kept).toBeUndefined()
    }).pipe(Effect.scoped))

  it.effect("drains what is queued without waiting out the second, and refuses a report offered after", () =>
    Effect.gen(function*() {
      const { queue, sent } = yield* queued()
      yield* yield* queue.offer(reportOf("a"))
      const b = yield* queue.offer(reportOf("b"))
      yield* queue.drain
      yield* b

      expect(sent).toEqual([{ at: 0, scenarios: ["a"] }, { at: 0, scenarios: ["b"] }])

      const late = yield* queue.offer(reportOf("late")).pipe(
        Effect.match({ onFailure: ({ message }) => message, onSuccess: () => "queued" })
      )

      expect(late).toContain("after its run's close()")
    }).pipe(Effect.scoped))
})
