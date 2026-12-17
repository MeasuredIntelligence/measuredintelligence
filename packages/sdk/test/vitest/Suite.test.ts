import { NodeServices } from "@effect/platform-node"
import { describe, expect, layer } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import * as path from "node:path"
import { plaintext, platformed } from "../Platform.ts"
import { runVitest, serve, type Wire } from "./Served.ts"

const suite = path.join(import.meta.dirname, "suite")

const runSuite = (args: ReadonlyArray<string>, env: Record<string, string>) =>
  runVitest({ cwd: suite, args: ["run", ...args], env })

const outcomesOf = (wire: Wire) => {
  const outcomes = new Map<string, Array<{ passed: boolean | undefined; errors: ReadonlyArray<string> }>>()

  for (const { report } of wire.reports) {
    const errors = (report.errors ?? []).map(({ message }) => message)
    outcomes.set(report.task.id, [...(outcomes.get(report.task.id) ?? []), { passed: report.passed, errors }])
  }

  return Object.fromEntries(outcomes)
}

const key = Redacted.value(plaintext(1))

describe("the Vitest integration", () => {
  layer(NodeServices.layer, { timeout: "120 seconds" })((it) => {
    it.effect("reports each attempt of each test, and each concurrent test's calls carry its own session", () =>
      Effect.gen(function*() {
        const { platform } = yield* platformed
        const { origin, wire } = yield* serve(platform)

        const ran = yield* runSuite(["--config", "vitest.config.ts"], { MEASURED_API_KEY: key, MEASURED_URL: origin })
        expect(ran.exitCode, ran.output).toBe(1)
        expect(ran.output).toContain(`measured runs show ${wire.reports[0]?.run}`)

        expect(outcomesOf(wire)).toEqual({
          "outcomes.suite.ts > passes": [{ passed: true, errors: [] }],
          "outcomes.suite.ts > fails": [{ passed: false, errors: [expect.stringContaining("expected 'refunded'")] }],
          "outcomes.suite.ts > passes on its third try": [
            { passed: false, errors: ["try 1 failed"] },
            { passed: false, errors: ["try 2 failed"] },
            { passed: true, errors: [] }
          ],
          "outcomes.suite.ts > fails its first repeat": [
            { passed: false, errors: ["the first repeat failed"] },
            { passed: true, errors: [] },
            { passed: true, errors: [] }
          ],
          "calls.suite.ts > calls first": [{ passed: true, errors: [] }],
          "calls.suite.ts > calls second": [{ passed: true, errors: [] }]
        })

        const passes = wire.reports.find(({ report }) => report.task.id === "outcomes.suite.ts > passes")?.report
        expect(passes).toMatchObject({
          task: {
            id: "outcomes.suite.ts > passes",
            prompt: "Refund order 1044: $340, it never came.",
            answer: "escalate"
          },
          rewards: { solved: { score: 1 } },
          reasons: { solved: "Escalated as the policy requires." }
        })

        const calling = wire.reports.filter(({ report }) => report.task.id.startsWith("calls.suite.ts"))
        expect(new Set(wire.calls)).toEqual(new Set(calling.map(({ report }) => report.session)))
        expect(wire.calls).toHaveLength(2)

        const run = wire.reports[0]?.run ?? ""
        expect(new Set(wire.reports.map((each) => each.run))).toEqual(new Set([run]))
        const stored = platform.run(run)
        expect(stored).toMatchObject({ status: "completed" })
        expect(new Set(stored?.reports.map(({ task }) => task.id)).size).toBe(6)
        expect(stored?.reports).toHaveLength(10)
      }).pipe(Effect.scoped))

    it.effect("reports two shards to one run, opened by their key", () =>
      Effect.gen(function*() {
        const { platform } = yield* platformed
        const { origin, wire } = yield* serve(platform)
        const env = { MEASURED_API_KEY: key, MEASURED_URL: origin, MEASURED_EVAL_KEY: "dummy-invocation" }

        yield* Effect.all(
          [1, 2].map((shard) => runSuite(["--config", "vitest.config.ts", `--shard=${shard}/2`], env)),
          { concurrency: "unbounded" }
        )

        const runs = new Set(wire.reports.map(({ run }) => run))
        expect(runs.size).toBe(1)
        expect(new Set(wire.reports.map(({ report }) => report.task.id.split(" > ")[0]))).toEqual(
          new Set(["outcomes.suite.ts", "calls.suite.ts"])
        )

        const stored = platform.run([...runs][0] ?? "")
        expect(stored).toMatchObject({ status: "completed" })
        expect(new Set(stored?.reports.map(({ task }) => task.id)).size).toBe(6)
      }).pipe(Effect.scoped))

    it.effect("opens a run for each project, of its own suite", () =>
      Effect.gen(function*() {
        const { platform } = yield* platformed
        const { origin, wire } = yield* serve(platform)

        yield* runSuite(["--config", "projects.config.ts"], { MEASURED_API_KEY: key, MEASURED_URL: origin })

        const suites = new Map<string, Set<string>>()

        for (const { report, run } of wire.reports) {
          const file = report.task.id.split(" > ")[0] ?? ""
          suites.set(run, (suites.get(run) ?? new Set()).add(file))
        }

        expect([...suites.values()]).toHaveLength(2)
        expect([...suites.values()]).toEqual(
          expect.arrayContaining([new Set(["outcomes.suite.ts"]), new Set(["calls.suite.ts"])])
        )

        for (const [run, files] of suites) {
          const taskset = files.has("calls.suite.ts") ? "calls" : "outcomes"
          expect(platform.run(run)).toMatchObject({
            status: "completed",
            taskset: { workload: "support-agent", taskset }
          })
        }
      }).pipe(Effect.scoped))

    it.effect("fails the suite before any test runs when the run can't be opened", () =>
      Effect.gen(function*() {
        const { platform } = yield* platformed
        const { origin, wire } = yield* serve(platform)

        const ran = yield* runSuite(["--config", "vitest.config.ts"], {
          MEASURED_API_KEY: Redacted.value(plaintext(2)),
          MEASURED_URL: origin
        })

        expect(ran.exitCode).not.toBe(0)
        expect(ran.output).toContain("MEASURED_API_KEY")
        expect(ran.output).not.toContain("passes on its third try")
        expect(wire.reports).toEqual([])
        expect(wire.calls).toEqual([])
      }).pipe(Effect.scoped))

    it.effect("says what the config lacks when it names no suite, or has no setup to open its run", () =>
      Effect.gen(function*() {
        const { platform } = yield* platformed
        const { origin, wire } = yield* serve(platform)
        const env = { MEASURED_API_KEY: key, MEASURED_URL: origin }

        const unnamed = yield* runSuite(["--config", "unnamed.config.ts"], env)
        expect(unnamed.exitCode).not.toBe(0)
        expect(unnamed.output).toContain("Name the suite this project reports")

        const unset = yield* runSuite(["--config", "unset.config.ts"], env)
        expect(unset.exitCode).not.toBe(0)
        expect(unset.output).toContain("No Measured Intelligence run was opened for this project")
        expect(wire.reports).toEqual([])
      }).pipe(Effect.scoped))
  })
})
