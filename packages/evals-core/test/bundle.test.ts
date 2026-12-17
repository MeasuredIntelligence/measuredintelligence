import { NodeServices } from "@effect/platform-node"
import { describe, expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Option, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as path from "node:path"

const packageRoot = path.join(import.meta.dirname, "..")

const src = path.join(packageRoot, "src")

const repoRoot = path.join(packageRoot, "../..")

const normalize = (file: string): string => file.split(path.sep).join("/")

const isInside = (file: string, directory: string): boolean => {
  const rel = path.relative(directory, file)

  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)
}

const isAllowedSchemaExternal = (specifier: string): boolean => specifier === "effect"

const isAllowedSchemaDeclarationExternal = (specifier: string): boolean =>
  specifier === "effect" || specifier === "effect/Brand" || specifier === "effect/Cause"

const isAllowedExternal = (specifier: string): boolean =>
  specifier === "effect" ||
  (specifier.startsWith("effect/") && specifier !== "effect/sql" && !specifier.startsWith("effect/sql/")) ||
  specifier === "@noble/hashes" ||
  specifier.startsWith("@noble/hashes/")

const uncommented = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

const matched = (text: string, pattern: RegExp): ReadonlyArray<string> =>
  [...text.matchAll(pattern)].flatMap(([, group]) => group === undefined ? [] : [group])

const bundleSpecifiersOf = (code: string): ReadonlyArray<string> => {
  const stripped = uncommented(code)

  return [
    ...matched(stripped, /^\s*(?:import|export)\s+(?:type\s+)?(?:[\w$*,\s]|\{[^}]*\})+?\bfrom\s*["']([^"']+)["']/gm),
    ...matched(stripped, /^\s*import\s*["']([^"']+)["']/gm),
    ...matched(stripped, /\bimport\s*\(\s*["']([^"']+)["']/g)
  ]
}

const declarationSpecifiersOf = (declaration: string): ReadonlyArray<string> => [
  ...matched(uncommented(declaration), /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g),
  ...matched(declaration, /^\/\/\/\s*<reference\s+path=["']([^"']+)["']/gm).map((file) =>
    file.startsWith(".") ? file : `./${file}`
  ),
  ...matched(declaration, /^\/\/\/\s*<reference\s+types=["']([^"']+)["']/gm).map((types) => `@types/${types}`)
]

const MetaImport = Schema.Struct({
  path: Schema.String,
  external: Schema.optionalKey(Schema.Boolean)
})

const MetaEntry = Schema.Struct({
  imports: Schema.Array(MetaImport)
})

const Metafile = Schema.Struct({
  inputs: Schema.Record(Schema.String, MetaEntry),
  outputs: Schema.Record(Schema.String, MetaEntry)
})

const isLocalMetaPath = (table: Readonly<Record<string, typeof MetaEntry.Type>>, importedPath: string): boolean =>
  Object.hasOwn(table, importedPath) || importedPath.startsWith(".") || path.isAbsolute(importedPath)

const resolveMetaImport = (
  table: Readonly<Record<string, typeof MetaEntry.Type>>,
  baseDir: string,
  owner: string,
  importedPath: string
): string =>
  !Object.hasOwn(table, importedPath) && importedPath.startsWith(".")
    ? path.resolve(path.dirname(path.resolve(baseDir, owner)), importedPath)
    : path.resolve(baseDir, importedPath)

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
const [outdir, metaPath, root, externalsJson, mutated, ...entrypoints] = process.argv.slice(2)
const escaped = mutated.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&")
const plugins = mutated === "" ? [] : [{
  name: "mutate-module",
  setup(build) {
    build.onLoad({ filter: new RegExp("/evals-core/src/" + escaped + "$") }, async ({ path }) => ({
      contents: (await Bun.file(path).text()) + "\nglobalThis.console.log('mutated')\n",
      loader: "ts"
    }))
  }
}]
const built = await Bun.build({
  entrypoints,
  root,
  outdir,
  target: "browser",
  format: "esm",
  splitting: true,
  metafile: true,
  external: JSON.parse(externalsJson),
  plugins
})
if (!built.success) {
  console.error(built.logs.join("\n"))
  process.exit(1)
}
await Bun.write(metaPath, JSON.stringify(built.metafile ?? { inputs: {}, outputs: {} }))
`

const publicEntrypoints = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const entries = yield* fs.readDirectory(src, { recursive: true })

  return entries
    .map(normalize)
    .filter((file) =>
      file.endsWith(".ts") &&
      !file.endsWith(".d.ts") &&
      !file.startsWith("internal/") &&
      !file.includes("/internal/")
    )
    .toSorted()
})

const FORBIDDEN_TOKENS = [
  "SqlClient",
  "Hyperdrive",
  "DurableObject",
  "cloudflare:",
  "@measuredintelligence/core",
  "packages/core/src/",
  "Storage/Bodies",
  "BodiesStoreError",
  "TrialRecorder",
  "CreditMeter"
] as const

const FORBIDDEN_SCHEMA_TOKENS = [
  "Context.Service",
  "@measuredintelligence/evals-core/",
  "@noble/hashes"
] as const

const ENGINE_MODULES = [
  "Scoring/ReplayEnv.ts",
  "Scoring/Scorers.ts",
  "Inference/ModelClient.ts",
  "Inference/Settings.ts"
] as const

const ALL_EXTERNALS = JSON.stringify(["effect", "effect/*", "@noble/hashes", "@noble/hashes/*"])

const SCHEMA_EXTERNALS = JSON.stringify(["effect"])

const schemasBundleWith = Effect.fnUntraced(function*(mutated: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem
  const rawDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "ambral-evals-core-schemas-" })
  const directory = yield* fs.realPath(rawDirectory).pipe(Effect.orElseSucceed(() => rawDirectory))
  const script = path.join(directory, "build.mjs")
  const entry = path.join(directory, "schemas.ts")
  const outdir = path.join(directory, "dist")
  const metaPath = path.join(directory, "meta.json")
  yield* fs.writeFileString(script, builder)

  yield* fs.writeFileString(
    entry,
    `import * as Schemas from ${JSON.stringify(path.join(src, "schemas.ts"))}\nexport { Schemas }\n`
  )

  yield* succeeds(
    ChildProcess.make(
      "bun",
      [
        script,
        outdir,
        metaPath,
        directory,
        SCHEMA_EXTERNALS,
        Option.getOrElse(mutated, () => ""),
        entry
      ],
      { cwd: packageRoot }
    )
  )

  const meta = yield* Schema.decodeEffect(Schema.fromJsonString(Metafile))(yield* fs.readFileString(metaPath))

  const emittedFiles = (yield* fs.readDirectory(outdir, { recursive: true }))
    .map(normalize)
    .filter((file) => file.endsWith(".js"))
    .toSorted()

  const files = yield* Effect.forEach(
    emittedFiles,
    (file) => Effect.map(fs.readFileString(path.join(outdir, file)), (contents) => ({ file, contents }))
  )

  return {
    entry,
    outdir,
    meta,
    files,
    combined: files.map(({ contents, file }) => `${file}\n${contents}`).join("\n")
  }
}, Effect.scoped)

describe("@measuredintelligence/evals-core boundary", () => {
  layer(NodeServices.layer, { timeout: "60 seconds" })((it) => {
    it.effect(
      "bundles every public entrypoint with only effect (non-sql) and @noble/hashes external",
      () =>
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const entries = yield* publicEntrypoints

          expect(entries.length).toBeGreaterThan(0)
          expect(entries).toContain("index.ts")
          expect(entries).toContain("schemas.ts")
          expect(entries).toContain("testing/index.ts")

          const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ambral-evals-core-bundle-" })
          const script = path.join(directory, "build.mjs")
          const outdir = path.join(directory, "dist")
          const metaPath = path.join(directory, "meta.json")
          yield* fs.writeFileString(script, builder)

          yield* succeeds(
            ChildProcess.make(
              "bun",
              [script, outdir, metaPath, src, ALL_EXTERNALS, "", ...entries.map((entry) => path.join(src, entry))],
              { cwd: packageRoot }
            )
          )

          const meta = yield* Schema.decodeEffect(Schema.fromJsonString(Metafile))(
            yield* fs.readFileString(metaPath)
          )

          const outsideInputs = Object.keys(meta.inputs).filter((input) =>
            !isInside(path.resolve(packageRoot, input), src)
          )

          expect(outsideInputs).toEqual([])

          const forbiddenInputImports = Object.entries(meta.inputs).flatMap(([input, info]) =>
            info.imports.flatMap((imported) => {
              if (isLocalMetaPath(meta.inputs, imported.path)) {
                return isInside(resolveMetaImport(meta.inputs, packageRoot, input, imported.path), src)
                  ? []
                  : [`${input} -> ${imported.path}`]
              }

              return imported.external === true && isAllowedExternal(imported.path)
                ? []
                : [`${input} -> ${imported.path}`]
            })
          )

          expect(forbiddenInputImports).toEqual([])

          const outsideOutputs = Object.keys(meta.outputs).filter((output) =>
            !isInside(path.resolve(outdir, output), outdir)
          )

          expect(outsideOutputs).toEqual([])

          const forbiddenOutputImports = Object.entries(meta.outputs).flatMap(([output, info]) =>
            info.imports.flatMap((imported) => {
              if (isLocalMetaPath(meta.outputs, imported.path)) {
                return isInside(resolveMetaImport(meta.outputs, outdir, output, imported.path), outdir)
                  ? []
                  : [`${output} -> ${imported.path}`]
              }

              return isAllowedExternal(imported.path) ? [] : [`${output} -> ${imported.path}`]
            })
          )

          expect(forbiddenOutputImports).toEqual([])

          const emittedFiles = (yield* fs.readDirectory(outdir, { recursive: true }))
            .map(normalize)
            .filter((file) => file.endsWith(".js"))

          expect(emittedFiles.length).toBeGreaterThanOrEqual(entries.length)

          const forbiddenBundleSpecifiers: Array<string> = []
          const foundForbiddenTokens: Array<string> = []

          for (const file of emittedFiles) {
            const full = path.join(outdir, file)
            const contents = yield* fs.readFileString(full)

            for (const specifier of bundleSpecifiersOf(contents)) {
              if (specifier.startsWith(".")) {
                if (!isInside(path.resolve(path.dirname(full), specifier), outdir)) {
                  forbiddenBundleSpecifiers.push(`${file} -> ${specifier}`)
                }
              } else if (!isAllowedExternal(specifier)) {
                forbiddenBundleSpecifiers.push(`${file} -> ${specifier}`)
              }
            }

            for (const token of FORBIDDEN_TOKENS) {
              if (contents.includes(token)) foundForbiddenTokens.push(`${file}: ${token}`)
            }
          }

          expect(forbiddenBundleSpecifiers).toEqual([])
          expect(foundForbiddenTokens).toEqual([])
        }).pipe(Effect.scoped),
      60_000
    )

    it.effect(
      "bundles schemas entrypoint standalone with only effect external, no services, and invariance to engine edits",
      () =>
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const baseline = yield* schemasBundleWith(Option.none())
          const realSrc = yield* fs.realPath(src).pipe(Effect.orElseSucceed(() => src))

          const outsideInputs: Array<string> = []

          for (const input of Object.keys(baseline.meta.inputs)) {
            const resolved = path.resolve(packageRoot, input)
            const realInput = yield* fs.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved))

            if (realInput !== baseline.entry && !isInside(realInput, realSrc)) outsideInputs.push(input)
          }

          expect(outsideInputs).toEqual([])
          expect(Object.keys(baseline.meta.inputs).some((input) => input.endsWith("Scoring/ReplayConfig.ts"))).toBe(
            true
          )

          const forbiddenInputImports: Array<string> = []

          for (const [input, info] of Object.entries(baseline.meta.inputs)) {
            for (const imported of info.imports) {
              if (isLocalMetaPath(baseline.meta.inputs, imported.path)) {
                const target = resolveMetaImport(baseline.meta.inputs, packageRoot, input, imported.path)
                const realTarget = yield* fs.realPath(target).pipe(Effect.orElseSucceed(() => target))

                if (!isInside(realTarget, realSrc)) forbiddenInputImports.push(`${input} -> ${imported.path}`)
              } else if (!(imported.external === true && isAllowedSchemaExternal(imported.path))) {
                forbiddenInputImports.push(`${input} -> ${imported.path}`)
              }
            }
          }

          expect(forbiddenInputImports).toEqual([])

          const forbiddenOutputImports = Object.entries(baseline.meta.outputs).flatMap(([output, info]) =>
            info.imports.flatMap((imported) => {
              if (isLocalMetaPath(baseline.meta.outputs, imported.path)) {
                return isInside(
                    resolveMetaImport(baseline.meta.outputs, baseline.outdir, output, imported.path),
                    baseline.outdir
                  )
                  ? []
                  : [`${output} -> ${imported.path}`]
              }

              return isAllowedSchemaExternal(imported.path) ? [] : [`${output} -> ${imported.path}`]
            })
          )

          expect(forbiddenOutputImports).toEqual([])
          expect(baseline.files.map(({ file }) => file)).toContain("schemas.js")

          const forbiddenBundleSpecifiers: Array<string> = []
          const foundForbiddenTokens: Array<string> = []

          for (const { contents, file } of baseline.files) {
            const full = path.join(baseline.outdir, file)

            for (const specifier of bundleSpecifiersOf(contents)) {
              if (specifier.startsWith(".")) {
                if (!isInside(path.resolve(path.dirname(full), specifier), baseline.outdir)) {
                  forbiddenBundleSpecifiers.push(`${file} -> ${specifier}`)
                }
              } else if (!isAllowedSchemaExternal(specifier)) {
                forbiddenBundleSpecifiers.push(`${file} -> ${specifier}`)
              }
            }

            for (const token of [...FORBIDDEN_TOKENS, ...FORBIDDEN_SCHEMA_TOKENS]) {
              if (contents.includes(token)) foundForbiddenTokens.push(`${file}: ${token}`)
            }
          }

          expect(forbiddenBundleSpecifiers).toEqual([])
          expect(foundForbiddenTokens).toEqual([])

          const mutated = yield* Effect.forEach(
            ENGINE_MODULES,
            (module) => Effect.map(schemasBundleWith(Option.some(module)), ({ combined }) => ({ module, combined })),
            { concurrency: "unbounded" }
          )

          for (const { combined, module } of mutated) {
            expect(combined, `schemas bundle must not depend on ${module}`).toBe(baseline.combined)
          }

          const configChanged = yield* schemasBundleWith(Option.some("Scoring/ReplayConfig.ts"))
          expect(configChanged.combined).not.toBe(baseline.combined)
        }),
      60_000
    )

    it.effect(
      "emits clean declarations with types: [], and schemas declarations transitively reference only effect and schema modules",
      () =>
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const entries = yield* publicEntrypoints
          const emitted = yield* fs.makeTempDirectoryScoped({ prefix: "ambral-evals-core-dts-" })

          const checked = yield* run(
            ChildProcess.make(
              path.join(repoRoot, "node_modules/.bin/tsc"),
              [
                "-p",
                path.join(packageRoot, "tsconfig.json"),
                "--composite",
                "false",
                "--incremental",
                "false",
                "--declaration",
                "--emitDeclarationOnly",
                "--outDir",
                emitted
              ],
              { cwd: packageRoot }
            )
          )

          expect(checked.stdout + checked.stderr).toBe("")
          expect(checked.exitCode).toBe(0)

          const emittedSrc = path.join(emitted, "src")

          const declarations = (yield* fs.readDirectory(emittedSrc, { recursive: true }))
            .map(normalize)
            .filter((file) => file.endsWith(".d.ts"))

          for (const entry of entries) {
            expect(declarations).toContain(entry.replace(/\.ts$/, ".d.ts"))
          }

          const forbiddenDeclarationSpecifiers: Array<string> = []

          for (const file of declarations) {
            const full = path.join(emittedSrc, file)
            const contents = yield* fs.readFileString(full)

            for (const specifier of declarationSpecifiersOf(contents)) {
              if (specifier.startsWith(".")) {
                if (!isInside(path.resolve(path.dirname(full), specifier), emittedSrc)) {
                  forbiddenDeclarationSpecifiers.push(`${file} -> ${specifier}`)
                }
              } else if (!isAllowedExternal(specifier)) {
                forbiddenDeclarationSpecifiers.push(`${file} -> ${specifier}`)
              }
            }
          }

          expect(forbiddenDeclarationSpecifiers).toEqual([])

          const visited = new Set<string>()
          const queue: Array<string> = ["schemas.d.ts"]
          const forbiddenSchemaDeclarations: Array<string> = []
          const forbiddenSchemaTokens: Array<string> = []

          while (queue.length > 0) {
            const rel = queue.shift()!

            if (visited.has(rel)) continue
            visited.add(rel)

            const full = path.join(emittedSrc, rel)
            const contents = yield* fs.readFileString(full)

            for (const token of FORBIDDEN_SCHEMA_TOKENS) {
              if (contents.includes(token)) forbiddenSchemaTokens.push(`${rel}: ${token}`)
            }

            for (const specifier of declarationSpecifiersOf(contents)) {
              if (specifier.startsWith(".")) {
                const resolved = path.resolve(path.dirname(full), specifier)

                if (!isInside(resolved, emittedSrc)) {
                  forbiddenSchemaDeclarations.push(`${rel} -> ${specifier}`)
                  continue
                }

                const target = normalize(path.relative(emittedSrc, resolved))
                  .replace(/\.ts$/, ".d.ts")
                  .replace(/\.js$/, ".d.ts")

                if (!visited.has(target)) queue.push(target)
              } else if (!isAllowedSchemaDeclarationExternal(specifier)) {
                forbiddenSchemaDeclarations.push(`${rel} -> ${specifier}`)
              }
            }
          }

          expect(visited.size).toBeGreaterThan(1)
          expect(forbiddenSchemaDeclarations).toEqual([])
          expect(forbiddenSchemaTokens).toEqual([])
        }).pipe(Effect.scoped),
      60_000
    )
  })
})
