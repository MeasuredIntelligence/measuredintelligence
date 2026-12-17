import { describe, expect, it } from "@effect/vitest"
import { EvalHeader, Ids } from "@measuredintelligence/api/report"
import { Effect, Exit, Fiber, Option, Schema } from "effect"
import { HttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import * as Ambral from "../src/Ambral.ts"
import { ReportError } from "../src/ReportError.ts"
import { type FakePlatform, haiku, plaintext, platformed, url } from "./Platform.ts"

const open = (platform: FakePlatform, options: Partial<Ambral.Options> = {}) =>
  Ambral.open({ workload: "support-agent", taskset: "refunds", apiKey: plaintext(1), url, ...options }).pipe(
    Effect.provideService(HttpClient.HttpClient, platform.httpClient)
  )

describe("the SDK", () => {
  it.effect("opens a run, hands a scenario its headers, reports it, and closes, as the run then reads", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed
      const run = yield* open(platform, { labels: { commit: "abc123" } })
      expect(run.model).toBe(haiku)

      const scenario = yield* run.scenario("refunds/over-the-limit", Option.none())
      expect(yield* Schema.decodeUnknownEffect(EvalHeader.Header)(scenario.headers[EvalHeader.NAME])).toEqual({
        run: run.id,
        workload: "support-agent",
        model: haiku
      })
      // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: the Gateway reads a call's session here
      expect(scenario.headers["x-session-id"]).toBe(scenario.session)
      const again = yield* run.scenario("refunds/over-the-limit", Option.none())
      expect(again.session).not.toBe(scenario.session)

      const result = {
        passed: false,
        rewards: { solved: { score: 0 } },
        reasons: { solved: "Refunded past the limit without escalating." },
        task: { prompt: "dummy prompt" }
      }

      const reported = yield* Effect.forkChild(
        Effect.all([scenario.report(result), again.report(result)], { concurrency: 2 })
      )

      yield* TestClock.adjust(1_000)
      yield* Fiber.join(reported)
      yield* run.close

      const stored = platform.run(run.id)
      expect(stored).toMatchObject({ status: "completed", labels: { commit: "abc123" } })
      expect(stored?.reports).toHaveLength(2)
      expect(new Set(stored?.reports.map(({ task }) => task.id))).toEqual(new Set(["refunds/over-the-limit"]))
      expect(stored?.reports.every(({ passed }) => passed === false)).toBe(true)
      expect(stored?.reports.map(({ rewards }) => rewards[Ids.ScorerName.make("solved")]?.score)).toEqual([0, 0])
    }).pipe(Effect.scoped))

  it.effect("rejects a report whose reward is off the scale before it sends any request, and still takes the next", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed
      const run = yield* open(platform)
      const scenario = yield* run.scenario("refunds/scored-out-of-ten", Option.none())
      const sent = platform.requests.length

      const refused = yield* Effect.flip(scenario.report({ rewards: { solved: { score: 7 } } }))
      expect(refused.message).toContain("refunds/scored-out-of-ten")
      expect(platform.requests.length).toBe(sent)

      yield* scenario.report({ rewards: { solved: { score: 0.7 } } })
      expect(platform.requests.length).toBe(sent + 1)
    }).pipe(Effect.scoped))

  it.effect("fails to open with a sentence that says what to do: a revoked key, a model outside the pool, no workload", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed

      const revoked = yield* Effect.flip(open(platform, { apiKey: plaintext(2) }))
      expect(revoked).toBeInstanceOf(ReportError)
      expect(revoked.message).toContain("MEASURED_API_KEY")

      const outside = yield* Effect.flip(open(platform, { model: "openai/gpt-6-luna" }))
      expect(outside.message).toContain("measured workloads pool add support-agent openai/gpt-6-luna")

      const missing = yield* Effect.flip(open(platform, { workload: "missing-agent" }))
      expect(missing.message).toContain("measured workloads create missing-agent")
    }).pipe(Effect.scoped))

  it.effect("closes once however often close is called, and a report after it rejects, saying so", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed
      const run = yield* open(platform)
      yield* run.close
      yield* run.close

      expect(platform.requests.filter((request) => request.endsWith("/close"))).toHaveLength(1)

      const exit = yield* Effect.exit((yield* run.scenario("refunds/late", Option.none())).report({ rewards: {} }))
      expect(Exit.isFailure(exit)).toBe(true)
      expect(Exit.isFailure(exit) && String(exit.cause)).toContain("after its run's close()")
    }).pipe(Effect.scoped))

  it.effect("closes the run, then fails naming each scenario this process ran that has no result", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed
      const run = yield* open(platform)
      yield* (yield* run.scenario("refunds/reported", Option.none())).report({ rewards: { solved: { score: 1 } } })
      yield* run.scenario("refunds/forgotten", Option.none())

      const failed = yield* Effect.flip(run.close)
      expect(failed.message).toContain("refunds/forgotten")
      expect(failed.message).not.toContain("refunds/reported")

      const stored = platform.run(run.id)
      expect(stored).toMatchObject({ status: "completed" })
      expect(stored?.reports).toHaveLength(1)
    }).pipe(Effect.scoped))

  it.effect("counts each scenario with no result, naming a reason they share once", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed
      const run = yield* open(platform)
      yield* run.scenario("refunds/forgotten", Option.none())
      yield* run.scenario("refunds/forgotten", Option.none())
      yield* run.scenario("refunds/also-forgotten", Option.none())

      const failed = yield* Effect.flip(run.close)
      expect(failed.message).toBe(
        "Measured Intelligence has no result for 3 of the scenarios this process ran:\n" +
          "- Scenario refunds/forgotten was never reported.\n" +
          "- Scenario refunds/also-forgotten was never reported."
      )
    }).pipe(Effect.scoped))

  it.effect("shares one run among the openers of one key, which completes once each closed it", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed
      const first = yield* open(platform, { key: "dummy-ci-run", source: "ci" })
      const second = yield* open(platform, { key: "dummy-ci-run", source: "ci" })
      expect(second.id).toBe(first.id)

      yield* (yield* first.scenario("refunds/a", Option.none())).report({ rewards: { solved: { score: 1 } } })
      yield* first.close
      expect(platform.run(first.id)?.status).toBe("open")

      yield* (yield* second.scenario("refunds/b", Option.none())).report({ rewards: { solved: { score: 0 } } })
      yield* second.close

      const stored = platform.run(first.id)
      expect(stored).toMatchObject({ status: "completed", source: "ci" })
      expect(new Set(stored?.reports.map(({ task }) => task.id))).toEqual(new Set(["refunds/a", "refunds/b"]))
    }).pipe(Effect.scoped))

  it.effect("takes the agent's own session, and closes naming a scenario Ambral refused, with why", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed
      const run = yield* open(platform)
      const session = "dummy-agent-session"

      const first = yield* run.scenario("refunds/a", Option.some({ session }))
      // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: the Gateway reads a call's session here
      expect({ session: first.session, header: first.headers["x-session-id"] }).toEqual({ session, header: session })
      yield* first.report({ rewards: { solved: { score: 1 } } })

      const second = yield* run.scenario("refunds/b", Option.some({ session }))
      yield* second.send({ rewards: { solved: { score: 1 } } })

      const failed = yield* Effect.flip(run.close)
      expect(failed.message).toContain("Scenario refunds/b: Session dummy-agent-session was already reported")
      expect(failed.message).not.toContain("Scenario refunds/a")
    }).pipe(Effect.scoped))

  it.effect("refuses a session that isn't a session id before anything is sent", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed
      const run = yield* open(platform)
      const sent = platform.requests.length

      const refused = yield* Effect.flip(run.scenario("refunds/a", Option.some({ session: "a session" })))
      expect(refused.message).toContain("refunds/a")
      expect(platform.requests.length).toBe(sent)
    }).pipe(Effect.scoped))

  it.effect("reports to a run another process opened, which completes once its opener closes it", () =>
    Effect.gen(function*() {
      const { platform } = yield* platformed
      const run = yield* open(platform)

      const joined = yield* Ambral.join({
        apiKey: plaintext(1),
        url,
        header: { run: Ids.RunId.make(run.id), workload: Ids.WorkloadName.make("support-agent"), model: haiku }
      }).pipe(Effect.provideService(HttpClient.HttpClient, platform.httpClient))

      const scenario = yield* joined.scenario("refunds/a", Option.none())
      yield* scenario.send({ passed: true, rewards: { solved: { score: 1 } } })
      yield* (yield* joined.scenario("refunds/skipped", Option.none())).drop
      yield* joined.flush
      yield* run.close

      const stored = platform.run(run.id)
      expect(stored).toMatchObject({ status: "completed" })
      expect(stored?.reports).toMatchObject([{ task: { id: "refunds/a" }, passed: true }])
    }).pipe(Effect.scoped))
})
