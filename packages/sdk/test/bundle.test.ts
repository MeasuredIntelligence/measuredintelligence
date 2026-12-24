import { NodeServices } from "@effect/platform-node"
import { describe, expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Redacted, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import * as path from "node:path"
import { specifiersOf } from "../src/scripts/Declarations.ts"
import { plaintext, platformed } from "./Platform.ts"
import { runVitest, serve, startVitest } from "./vitest/Served.ts"

const packageRoot = path.join(import.meta.dirname, "..")

const repoRoot = path.join(packageRoot, "../..")

const run = Effect.fnUntraced(function*(command: ChildProcess.Command) {
  const handle = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).spawn(command)
  const text = (stream: typeof handle.stdout) => Stream.mkString(Stream.decodeText(stream))

  const [stdout, stderr, exitCode] = yield* Effect.all([text(handle.stdout), text(handle.stderr), handle.exitCode], {
    concurrency: "unbounded"
  })

  return { stdout, stderr, exitCode }
}, Effect.scoped)

const succeeds = Effect.fnUntraced(function*(command: ChildProcess.Command) {
  const ran = yield* run(command)

  if (ran.exitCode !== 0) return yield* Effect.die(new Error(`${ran.stdout}${ran.stderr}`))

  return ran.stdout
})

const builder = String.raw`
const [outfile, build, changed] = process.argv.slice(2)
const { bundling } = await import(build)
const addStatement = {
  name: "add-statement",
  setup(build) {
    build.onLoad({ filter: new RegExp("/packages/" + changed + "$") }, async ({ path }) => {
      return { contents: (await Bun.file(path).text()) + "\nglobalThis.console.log('added')\n", loader: "ts" }
    })
  }
}
const built = await Bun.build({ ...bundling, plugins: changed === undefined ? [] : [addStatement] })
if (!built.success) {
  console.error(built.logs.join("\n"))
  process.exit(1)
}
const texts = await Promise.all(built.outputs.map(async (output) => output.path + "\n" + await output.text()))
await Bun.write(outfile, texts.join("\n"))
`

const bundleWith = Effect.fnUntraced(function*(changed: string | undefined) {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ambral-evals-bundle-" })
  const [script, file] = [path.join(directory, "build.mjs"), path.join(directory, "evals.js")]
  yield* fs.writeFileString(script, builder)

  yield* succeeds(
    ChildProcess.make(
      "bun",
      [script, file, path.join(packageRoot, "src/scripts/build.ts"), ...(changed === undefined ? [] : [changed])],
      { cwd: packageRoot }
    )
  )

  return yield* fs.readFileString(file)
}, Effect.scoped)

const suite = {
  "vitest.config.ts": `
import { evals } from "measuredintelligence/evals/vitest/config"
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["calls.eval.ts"],
    ...evals({ workload: "support-agent", taskset: "calls", labels: { commit: "abc123" } })
  }
})
`,
  "refunds.ts": `
import { fetch, openRun, type ScenarioResult } from "measuredintelligence/evals"
import { test } from "measuredintelligence/evals/vitest"

test("over the limit", async ({ scenario }) => {
  const headers: Readonly<Record<string, string>> = scenario.headers
  await fetch("https://gateway.dummy.test/v1/messages", { method: "POST", headers })
  scenario.score("solved", 1, "Escalated as the policy requires.")
})

export const script = async () => {
  const run = await openRun({ workload: "support-agent", taskset: "refunds", model: "anthropic/claude-haiku-5-5" })
  const scenario = run.scenario("refunds/over-the-limit", { session: "dummy-agent-session" })
  const answer: string = await scenario.run(async () => "an agent's answer")
  const result: ScenarioResult = { passed: true, rewards: { solved: { score: 1 } }, reasons: { solved: answer } }
  await scenario.report(result)
  await run.close()
}
`,
  "calls.eval.ts": `
import { fetch } from "measuredintelligence/evals"
import { test } from "measuredintelligence/evals/vitest"
import { expect } from "vitest"

let started = 0
let release = () => {}
const both = new Promise<void>((resolve) => {
  release = resolve
})

const call = async (): Promise<unknown> => {
  started++
  if (started === 2) release()
  await both
  const response = await fetch(process.env["MEASURED_URL"] + "/gateway/v1/messages", { method: "POST" })
  return response.json()
}

test.concurrent("calls first", async ({ scenario }) => {
  expect(await call()).toEqual({ session: scenario.session })
})

test.concurrent("calls second", async ({ scenario }) => {
  expect(await call()).toEqual({ session: scenario.session })
})
`,
  "tsconfig.json": tsconfig(["*.ts"]),
  "tsconfig.config.json": tsconfig(["vitest.config.ts"])
}

function tsconfig(include: ReadonlyArray<string>): string {
  return JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      lib: ["ES2023"],
      module: "NodeNext",
      strict: true,
      exactOptionalPropertyTypes: true,
      noEmit: true,
      skipLibCheck: false,
      types: ["node"]
    },
    include
  })
}

const packed = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ambral-evals-pack-" })
  const project = path.join(directory, "suite")
  const installed = path.join(project, "node_modules/measuredintelligence")

  // `npm pack` runs `prepack`, the build, as a release's `npm publish` does, and prints the tarball's name last
  // (https://docs.npmjs.com/cli/v11/using-npm/scripts#life-cycle-scripts).
  const printed = yield* succeeds(
    ChildProcess.make("npm", ["pack", "--pack-destination", directory, "--silent"], { cwd: packageRoot })
  )

  yield* fs.makeDirectory(installed, { recursive: true })
  yield* succeeds(
    ChildProcess.make("tar", [
      "-xzf",
      path.join(directory, printed.trim().split("\n").at(-1) ?? ""),
      "-C",
      installed,
      "--strip-components=1"
    ])
  )

  for (const dependency of ["vitest", "@types/node"]) {
    yield* fs.makeDirectory(path.dirname(path.join(project, "node_modules", dependency)), { recursive: true })
    yield* fs.symlink(
      path.join(packageRoot, "node_modules", dependency),
      path.join(project, "node_modules", dependency)
    )
  }

  for (const [name, text] of Object.entries(suite)) yield* fs.writeFileString(path.join(project, name), text)

  return { project, installed }
})

const typecheck = (project: string, config: string) =>
  run(ChildProcess.make(path.join(repoRoot, "node_modules/.bin/tsc"), ["-p", path.join(project, config)], {
    cwd: project
  }))

const vitestOf = (project: string) => path.join(project, "node_modules/vitest/vitest.mjs")

describe("the SDK's bundle", () => {
  layer(NodeServices.layer, { timeout: "120 seconds" })((it) => {
    it.effect(
      "holds none of evals-core's replay engine or core's SQL: changing ReplayEnv, Scorers, ModelClient or Run leaves it as it is, and OfflineReport and Score don't",
      () =>
        Effect.gen(function*() {
          const [bundle, replayEnv, scorers, modelClient, coreRun, datasets, offlineReport, score] = yield* Effect.all(
            [
              bundleWith(undefined),
              bundleWith("evals-core/src/Scoring/ReplayEnv.ts"),
              bundleWith("evals-core/src/Scoring/Scorers.ts"),
              bundleWith("evals-core/src/Inference/ModelClient.ts"),
              bundleWith("core/src/Scoring/Run.ts"),
              bundleWith("datasets-core/src/Replay/Replay.ts"),
              bundleWith("api/src/Scoring/OfflineReport.ts"),
              bundleWith("evals-core/src/Scoring/Score.ts")
            ],
            { concurrency: "unbounded" }
          )

          expect(replayEnv === bundle, "a change to ReplayEnv changed the bundle").toBe(true)
          expect(scorers === bundle, "a change to Scorers changed the bundle").toBe(true)
          expect(modelClient === bundle, "a change to ModelClient changed the bundle").toBe(true)
          expect(coreRun === bundle, "a change to core's Run changed the bundle").toBe(true)
          expect(datasets === bundle, "a change to datasets-core changed the bundle").toBe(true)
          expect(offlineReport === bundle, "a change to OfflineReport left the bundle as it was").toBe(false)
          expect(score === bundle, "a change to Score left the bundle as it was").toBe(false)
          expect(bundle).not.toContain("@measuredintelligence/core")
          expect(bundle).not.toContain("SqlClient")
          expect(bundle).not.toContain("effect/sql")
        })
    )

    it.effect("packs into a package whose declarations name nothing outside it but its peers, which a suite type-checks against", () =>
      Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        const { installed, project } = yield* packed

        const declarations = (yield* fs.readDirectory(installed, { recursive: true })).filter((file) =>
          file.endsWith(".d.ts")
        )

        const outside = new Set<string>()

        for (const file of declarations) {
          for (const specifier of specifiersOf(yield* fs.readFileString(path.join(installed, file)))) {
            if (!specifier.startsWith(".")) outside.add(specifier)
          }
        }

        expect(declarations).toContain(path.join("dist", "index.d.ts"))
        expect([...outside].toSorted()).toEqual(["vitest", "vitest/node"])
        expect(yield* fs.exists(path.join(installed, "README.md"))).toBe(true)
        expect(yield* fs.exists(path.join(installed, "LICENSE"))).toBe(true)
        expect(yield* fs.readFileString(path.join(installed, "dist", "THIRD_PARTY_NOTICES"))).toMatch(
          /^effect@\S+ \(MIT\)$/m
        )

        for (const config of ["tsconfig.json", "tsconfig.config.json"]) {
          const checked = yield* typecheck(project, config)

          expect(checked.stdout + checked.stderr, config).toBe("")
          expect(checked.exitCode, config).toBe(0)
        }
      }).pipe(Effect.scoped))

    it.effect("runs a suite from the packed package: its setup loaded from it, and each test's calls through its fetch", () =>
      Effect.gen(function*() {
        const { platform } = yield* platformed
        const { origin, wire } = yield* serve(platform)
        const { project } = yield* packed

        const ran = yield* runVitest({
          cwd: project,
          args: ["run"],
          env: { MEASURED_API_KEY: Redacted.value(plaintext(1)), MEASURED_URL: origin },
          vitest: vitestOf(project)
        })

        expect(ran.exitCode, ran.output).toBe(0)
        expect(wire.reports.map(({ report }) => report.task.id).toSorted()).toEqual([
          "calls.eval.ts > calls first",
          "calls.eval.ts > calls second"
        ])
        expect(new Set(wire.calls)).toEqual(new Set(wire.reports.map(({ report }) => report.session)))
        expect(wire.calls).toHaveLength(2)

        const opened = wire.reports[0]?.run ?? ""
        expect(platform.run(opened)).toMatchObject({ status: "completed", labels: { commit: "abc123" } })
      }).pipe(Effect.scoped))

    it.effect("in watch mode, closes the run before each rerun and opens another for it", () =>
      Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        const { platform } = yield* platformed
        const { origin, wire } = yield* serve(platform)
        const { project } = yield* packed

        const watching = yield* startVitest({
          cwd: project,
          args: ["watch"],
          env: { MEASURED_API_KEY: Redacted.value(plaintext(1)), MEASURED_URL: origin },
          vitest: vitestOf(project)
        })

        yield* Effect.forkScoped(Stream.runDrain(watching.output))

        const reported = (count: number) =>
          Effect.gen(function*() {
            while (wire.reports.length < count) yield* Effect.sleep("50 millis")
          }).pipe(Effect.timeout("60 seconds"), TestClock.withLive)

        yield* reported(2)
        const calls = path.join(project, "calls.eval.ts")
        yield* fs.writeFileString(calls, `${yield* fs.readFileString(calls)}\n// changed\n`)
        yield* reported(4)

        const runs = wire.reports.map((each) => each.run)
        const [first, second] = [...new Set(runs)]
        expect(second).toBeDefined()
        expect(new Set(runs.slice(0, 2))).toEqual(new Set([first]))
        expect(new Set(runs.slice(2))).toEqual(new Set([second]))

        const closed = platform.run(first ?? "")
        expect(closed).toMatchObject({ status: "completed" })
        expect(closed?.reports).toHaveLength(2)
      }).pipe(Effect.scoped))
  })
})
