import { NodeServices } from "@effect/platform-node"
import { describe, expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as path from "node:path"
import manifest from "../package.json" with { type: "json" }

const packageRoot = path.join(import.meta.dirname, "..")

const runtime = manifest.exports["."]

const schemas = manifest.exports["./schemas"]

const FORBIDDEN_TOKENS = [
  "@measuredintelligence/core",
  "@noble/hashes",
  "SqlClient",
  "DurableObject",
  "cloudflare:",
  "Hyperdrive",
  "TrialRecorder",
  "CreditMeter",
  "OrgKey"
]

const matches = (specifier: string, prefix: string) => specifier === prefix || specifier.startsWith(`${prefix}/`)

const allowed = (entry: string, specifier: string): boolean => {
  if (specifier === "effect" || specifier === "@measuredintelligence/evals-core/schemas") return true

  if (entry === schemas) return specifier === "effect/Brand" || specifier === "effect/Cause"

  if (specifier.startsWith("effect/")) {
    return !["effect/ai", "effect/sql", "effect/crypto", "effect/process", "effect/testing"].some((prefix) =>
      matches(specifier, prefix)
    )
  }

  return matches(specifier, "@measuredintelligence/evals-core") &&
    !matches(specifier, "@measuredintelligence/evals-core/testing") &&
    !matches(specifier, "@measuredintelligence/evals-core/fixtures") &&
    specifier !== "@measuredintelligence/evals-core/Inference/WireJson"
}

const run = Effect.fnUntraced(function*(command: ChildProcess.Command) {
  const handle = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).spawn(command)

  const [output, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode], {
    concurrency: "unbounded"
  })

  expect(code, output).toBe(0)
}, Effect.scoped)

const Metafile = Schema.Struct({
  inputs: Schema.Record(
    Schema.String,
    Schema.Struct({
      imports: Schema.Array(Schema.Struct({ path: Schema.String, external: Schema.optionalKey(Schema.Boolean) }))
    })
  )
})

const normalizeInput = (directory: string, value: string): string =>
  path.posix.normalize((path.isAbsolute(value) ? path.relative(directory, value) : value).replaceAll("\\", "/"))

const resolveImported = (directory: string, from: string, specifier: string): string =>
  specifier.startsWith(".")
    ? path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
    : normalizeInput(directory, specifier)

const bundle = Effect.fnUntraced(function*(directory: string, entry: string) {
  const fs = yield* FileSystem.FileSystem
  const meta = path.join(directory, "meta.json")
  const file = path.join(directory, "bundle.js")

  yield* run(ChildProcess.make("bun", [
    "build",
    entry,
    "--target=browser",
    "--packages=external",
    `--metafile=${meta}`,
    `--outfile=${file}`
  ], { cwd: directory }))

  const { inputs } = yield* Schema.decodeEffect(Schema.fromJsonString(Metafile))(yield* fs.readFileString(meta))
  const normalized = new Set(Object.keys(inputs).map((key) => normalizeInput(directory, key)))

  for (const [input, { imports }] of Object.entries(inputs)) {
    const normalizedInput = normalizeInput(directory, input)
    expect(normalizedInput).toMatch(/^src\//)

    for (const imported of imports) {
      const target = imported.external === true
        ? imported.path
        : resolveImported(directory, normalizedInput, imported.path)

      const valid = imported.external === true ? allowed(entry, target) : normalized.has(target)

      expect(valid, `${input} imports ${imported.path}`).toBe(true)
    }
  }

  const code = yield* fs.readFileString(file)

  for (const token of FORBIDDEN_TOKENS) expect(code).not.toContain(token)

  if (entry === schemas) expect(code).not.toContain("Context.Service")

  return code
})

const declarationOf = (file: string) => file.replace(/\.js$|(?<!\.d)\.ts$/, ".d.ts")

const specifiersOf = (declaration: string) => {
  const text = declaration.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  return [
    ...text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g),
    ...declaration.matchAll(/^\/\/\/\s*<reference\s+(?:path|types)=["']([^"']+)["']/gm)
  ].flatMap(([, specifier]) => specifier === undefined ? [] : [specifier])
}

const runtimeModules = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const source = yield* fs.readFileString(path.join(packageRoot, runtime))

  return specifiersOf(source).flatMap((specifier) =>
    specifier.startsWith(".") ? [path.join(path.dirname(runtime), specifier)] : []
  )
})

describe("@measuredintelligence/ingest-core boundary", () => {
  layer(NodeServices.layer, { timeout: "60 seconds" })((it) => {
    it.effect("bundles for browsers with portable externals and keeps runtime code out of schemas", () =>
      Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ingest-core-bundle-" })
        yield* fs.copy(path.join(packageRoot, "src"), path.join(directory, "src"))

        const modules = yield* runtimeModules
        const contract = yield* bundle(directory, schemas)
        let engine = yield* bundle(directory, runtime)

        expect(modules.length).toBeGreaterThan(0)

        for (const file of modules) {
          yield* fs.writeFileString(path.join(directory, file), "\nglobalThis.console.log('changed')\n", { flag: "a" })
          const changed = yield* bundle(directory, runtime)

          expect(changed, file).not.toBe(engine)
          expect(yield* bundle(directory, schemas), file).toBe(contract)
          engine = changed
        }
      }).pipe(Effect.scoped))

    it.effect(
      "keeps transitive declarations portable and the schemas independent of the runtime",
      () =>
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ingest-core-dts-" })

          yield* run(ChildProcess.make(path.join(packageRoot, "../../node_modules/.bin/tsc"), [
            "-p",
            "tsconfig.json",
            "--composite",
            "false",
            "--incremental",
            "false",
            "--declaration",
            "--emitDeclarationOnly",
            "--outDir",
            directory
          ], { cwd: packageRoot }))

          for (const entry of [runtime, schemas]) {
            const pending = [declarationOf(path.normalize(entry))]
            const seen = new Set<string>()

            for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
              if (seen.has(file)) continue

              seen.add(file)

              const text = yield* fs.readFileString(path.join(directory, file))

              if (entry === schemas) expect(text).not.toContain("Context.Service")

              for (const specifier of specifiersOf(text)) {
                if (specifier.startsWith(".")) {
                  const target = declarationOf(path.join(path.dirname(file), specifier))
                  expect(target).toMatch(/^src\//)
                  pending.push(target)
                } else {
                  expect(allowed(entry, specifier), `${file} imports ${specifier}`).toBe(true)
                }
              }
            }

            if (entry === schemas) {
              for (const file of yield* runtimeModules) expect(seen.has(declarationOf(file)), file).toBe(false)
            }
          }
        }).pipe(Effect.scoped),
      60_000
    )

    it.effect("carries zero @noble/hashes or internal/digest when workspace dependencies are bundled inline", () =>
      Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ingest-core-inline-" })
        const meta = path.join(directory, "meta.json")
        const file = path.join(directory, "bundle.js")

        yield* run(ChildProcess.make("bun", [
          "build",
          path.join(packageRoot, runtime),
          "--target=browser",
          "--external=effect",
          "--external=effect/*",
          `--metafile=${meta}`,
          `--outfile=${file}`
        ], { cwd: packageRoot }))

        const { inputs } = yield* Schema.decodeEffect(Schema.fromJsonString(Metafile))(yield* fs.readFileString(meta))

        for (const input of Object.keys(inputs)) {
          expect(input).not.toContain("@noble/hashes")
          expect(input).not.toContain("internal/digest")
          expect(input).not.toContain("packages/core/")
        }

        const code = yield* fs.readFileString(file)

        for (const token of FORBIDDEN_TOKENS) expect(code).not.toContain(token)
      }).pipe(Effect.scoped))
  })
})
