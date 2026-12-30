import { NodeServices } from "@effect/platform-node"
import { describe, expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Option, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as path from "node:path"

const packageRoot = path.join(import.meta.dirname, "..")

const src = path.join(packageRoot, "src")

const repoRoot = path.join(packageRoot, "../..")

const evalsCoreSrc = path.join(repoRoot, "packages/evals-core/src")

const datasetsCoreSrc = path.join(repoRoot, "packages/datasets-core/src")

const SQL_TYPE_ONLY_DECLARATIONS = new Set(["Api/Database.d.ts", "Api/ReportApi.d.ts", "Auth/Auth.d.ts"])

const FORBIDDEN_EFFECT_SUBPATHS = [
  "effect/sql",
  "effect/crypto",
  "effect/ai",
  "effect/process",
  "effect/testing"
] as const

const FORBIDDEN_TOKENS = [
  "SqlClient",
  "SqlSchema",
  "Hyperdrive",
  "DurableObject",
  "cloudflare:",
  "@measuredintelligence/core",
  "packages/core/src/",
  "@noble/hashes",
  "TrialRecorder",
  "CreditMeter",
  "OrgKey"
] as const

const FORBIDDEN_BY_ENTRYPOINT: Record<"index.ts" | "cli.ts" | "report.ts", ReadonlyArray<string>> = {
  "index.ts": [],
  "cli.ts": ["BillingGroup", "DecryptionLogGroup", "OAuthStarted"],
  "report.ts": ["OperatorActor", "ReportLimiter", "LimiterError", "TypedEmail", "ClientIp"]
}

const INVARIANT_MODULES = [
  "packages/evals-core/src/Scoring/ReplayEnv.ts",
  "packages/evals-core/src/Scoring/Scorers.ts",
  "packages/evals-core/src/Inference/ModelClient.ts",
  "packages/datasets-core/src/Example/Example.ts",
  "packages/datasets-core/src/Replay/Replay.ts",
  "packages/datasets-core/src/Export/Export.ts",
  "packages/core/src/Scoring/Run.ts"
] as const

const EXTRA_INVARIANT_BY_ENTRYPOINT: Record<"index.ts" | "cli.ts" | "report.ts", ReadonlyArray<string>> = {
  "index.ts": [],
  "cli.ts": [
    "packages/api/src/Api/AuthApi.ts",
    "packages/api/src/Api/ReportApi.ts",
    "packages/api/src/Org/Invitations.ts"
  ],
  "report.ts": [
    "packages/api/src/Api/PlatformApi.ts",
    "packages/api/src/Ids.ts",
    "packages/datasets-core/src/Example/Preparation.ts"
  ]
}

const REACHABLE_MODULES = [
  "packages/api/src/Scoring/OfflineReport.ts",
  "packages/evals-core/src/Scoring/Score.ts"
] as const

const EXTERNALS = JSON.stringify(["effect", "effect/*"])

const PackageManifest = Schema.Struct({
  exports: Schema.Record(Schema.String, Schema.NullOr(Schema.String))
})

const normalize = (file: string): string => file.split(path.sep).join("/")

const toDeclarationPath = (file: string): string => file.replace(/\.js$|(?<!\.d)\.ts$/, ".d.ts")

const isInside = (file: string, directory: string): boolean => {
  const rel = path.relative(directory, file)

  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)
}

const matchesPrefix = (specifier: string, prefix: string): boolean =>
  specifier === prefix || specifier.startsWith(`${prefix}/`)

const isAllowedRuntimeExternal = (specifier: string): boolean =>
  specifier === "effect" ||
  (specifier.startsWith("effect/") &&
    !FORBIDDEN_EFFECT_SUBPATHS.some((prefix) => matchesPrefix(specifier, prefix)))

const isAllowedDeclarationExternal = (specifier: string): boolean =>
  specifier === "@measuredintelligence/evals-core/schemas" ||
  specifier === "@measuredintelligence/datasets-core/schemas" ||
  specifier === "@measuredintelligence/ingest-core/schemas" ||
  isAllowedRuntimeExternal(specifier)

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

const declarationSpecifiersOf = (declaration: string): ReadonlyArray<string> => {
  const stripped = uncommented(declaration)

  return [
    ...matched(stripped, /^\s*(?:import|export)\s+(?:type\s+)?(?:[\w$*,\s]|\{[^}]*\})+?\bfrom\s*["']([^"']+)["']/gm),
    ...matched(stripped, /^\s*import\s*["']([^"']+)["']/gm),
    ...matched(stripped, /\bimport\s*\(\s*["']([^"']+)["']/g),
    ...matched(declaration, /^\/\/\/\s*<reference\s+path=["']([^"']+)["']/gm).map((file) =>
      file.startsWith(".") ? file : `./${file}`
    ),
    ...matched(declaration, /^\/\/\/\s*<reference\s+types=["']([^"']+)["']/gm).map((types) => `@types/${types}`)
  ]
}

const hasOnlyTypeOnlySqlImports = (declaration: string): boolean => {
  const stripped = uncommented(declaration)

  if (
    /^\s*import\s*["']effect\/sql["']/m.test(stripped) ||
    /^\s*export\b[^;]*\bfrom\s*["']effect\/sql["']/m.test(stripped) ||
    /\bimport\s*\(\s*["']effect\/sql["']/.test(stripped)
  ) {
    return false
  }

  const clauses = matched(stripped, /^\s*import\s+([^;]*?)\bfrom\s*["']effect\/sql["']/gm)

  if (clauses.length === 0) return false

  return clauses.every((raw) => {
    const clause = raw.trim()

    if (/^type(?:\s|\{|\*)/.test(clause)) return true

    if (clause.startsWith("{") && clause.endsWith("}")) {
      const members = clause.slice(1, -1).split(",").map((part) => part.trim()).filter((part) => part !== "")

      return members.length > 0 && members.every((member) => /^type\s+/.test(member))
    }

    return false
  })
}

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

const resolveMetaImport = Effect.fnUntraced(function*(
  table: Readonly<Record<string, typeof MetaEntry.Type>>,
  baseDir: string,
  owner: string,
  importedPath: string
) {
  const fromBase = path.resolve(baseDir, importedPath)

  if (Object.hasOwn(table, importedPath) || !importedPath.startsWith(".")) return fromBase

  const fs = yield* FileSystem.FileSystem

  if (yield* fs.exists(fromBase)) return fromBase

  return path.resolve(path.dirname(path.resolve(baseDir, owner)), importedPath)
})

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

const realPathOrSelf = (file: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem

    return yield* fs.realPath(file).pipe(Effect.orElseSucceed(() => file))
  })

const exportedEntrypoints = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem

  const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(PackageManifest))(
    yield* fs.readFileString(path.join(packageRoot, "package.json"))
  )

  return [
    ...new Set(
      Object.values(manifest.exports).flatMap((target) =>
        target !== null && target.startsWith("./src/") && target.endsWith(".ts")
          ? [target.slice("./src/".length)]
          : []
      )
    )
  ].toSorted()
})

const builder = String.raw`
const [outdir, metaPath, root, externalsJson, mutatedSuffix, ...entrypoints] = process.argv.slice(2)
const escaped = mutatedSuffix.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&")
const plugins = mutatedSuffix === "" ? [] : [{
  name: "mutate-module",
  setup(build) {
    build.onLoad({ filter: new RegExp("/" + escaped + "$") }, async ({ path }) => ({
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

const bundleEntrypoints = Effect.fnUntraced(
  function*(entrypoints: ReadonlyArray<string>, mutated: Option.Option<string>) {
    const fs = yield* FileSystem.FileSystem
    const rawDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "ambral-api-bundle-" })
    const directory = yield* realPathOrSelf(rawDirectory)
    const script = path.join(directory, "build.mjs")
    const entriesDir = path.join(directory, "entries")
    const outdir = path.join(directory, "dist")
    const metaPath = path.join(directory, "meta.json")
    yield* fs.writeFileString(script, builder)

    const wrapped = yield* Effect.forEach(entrypoints, (entry) =>
      Effect.gen(function*() {
        const wrapper = path.join(entriesDir, entry)
        yield* fs.makeDirectory(path.dirname(wrapper), { recursive: true })
        yield* fs.writeFileString(
          wrapper,
          `import * as Entry from ${JSON.stringify(path.join(src, entry))}\nexport { Entry }\n`
        )

        return wrapper
      }))

    const mutatedSuffix = Option.match(mutated, {
      onNone: () => "",
      onSome: (repoRelative) => repoRelative.replace(/^packages\//, "")
    })

    yield* succeeds(
      ChildProcess.make(
        "bun",
        [
          script,
          outdir,
          metaPath,
          entriesDir,
          EXTERNALS,
          mutatedSuffix,
          ...wrapped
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
      entriesDir,
      outdir,
      meta,
      files,
      combined: files.map(({ contents, file }) => `${file}\n${contents}`).join("\n")
    }
  },
  Effect.scoped
)

const checkAllowedInput = (
  resolved: string,
  realApiSrc: string,
  realEvalsCoreSrc: string,
  realDatasetsCoreSrc: string,
  allowDatasetsCore: boolean
): boolean =>
  isInside(resolved, realApiSrc) ||
  isInside(resolved, realEvalsCoreSrc) ||
  (allowDatasetsCore && isInside(resolved, realDatasetsCoreSrc))

const verifyBundleBoundary = Effect.fnUntraced(
  function*(
    label: string,
    entrypoints: ReadonlyArray<string>,
    bundle: {
      readonly entriesDir: string
      readonly outdir: string
      readonly meta: typeof Metafile.Type
      readonly files: ReadonlyArray<{ readonly file: string; readonly contents: string }>
    },
    extraForbiddenTokens: ReadonlyArray<string>,
    allowDatasetsCore: boolean
  ) {
    const realApiSrc = yield* realPathOrSelf(src)
    const realEvalsCoreSrc = yield* realPathOrSelf(evalsCoreSrc)
    const realDatasetsCoreSrc = yield* realPathOrSelf(datasetsCoreSrc)
    const realOutdir = yield* realPathOrSelf(bundle.outdir)

    const outsideInputs: Array<string> = []
    let hasEvalsCoreInput = false
    let hasDatasetsCoreInput = false

    for (const input of Object.keys(bundle.meta.inputs)) {
      const realInput = yield* realPathOrSelf(path.resolve(packageRoot, input))

      if (isInside(realInput, realEvalsCoreSrc)) hasEvalsCoreInput = true

      if (isInside(realInput, realDatasetsCoreSrc)) hasDatasetsCoreInput = true

      if (
        !isInside(realInput, bundle.entriesDir) &&
        !checkAllowedInput(realInput, realApiSrc, realEvalsCoreSrc, realDatasetsCoreSrc, allowDatasetsCore)
      ) {
        outsideInputs.push(input)
      }
    }

    expect(outsideInputs, label).toEqual([])

    const forbiddenInputImports: Array<string> = []

    for (const [input, info] of Object.entries(bundle.meta.inputs)) {
      for (const imported of info.imports) {
        if (isLocalMetaPath(bundle.meta.inputs, imported.path)) {
          const realTarget = yield* realPathOrSelf(
            yield* resolveMetaImport(bundle.meta.inputs, packageRoot, input, imported.path)
          )

          if (!checkAllowedInput(realTarget, realApiSrc, realEvalsCoreSrc, realDatasetsCoreSrc, allowDatasetsCore)) {
            forbiddenInputImports.push(`${input} -> ${imported.path}`)
          }
        } else if (
          imported.external !== true &&
          ((imported.path === "@measuredintelligence/evals-core/schemas" && hasEvalsCoreInput) ||
            (allowDatasetsCore &&
              imported.path === "@measuredintelligence/datasets-core/schemas" &&
              hasDatasetsCoreInput))
        ) {
          continue
        } else if (!(imported.external === true && isAllowedRuntimeExternal(imported.path))) {
          forbiddenInputImports.push(`${input} -> ${imported.path}`)
        }
      }
    }

    expect(forbiddenInputImports, label).toEqual([])

    const outsideOutputs: Array<string> = []

    for (const output of Object.keys(bundle.meta.outputs)) {
      const realOutput = yield* realPathOrSelf(path.resolve(bundle.outdir, output))

      if (!isInside(realOutput, realOutdir)) outsideOutputs.push(output)
    }

    expect(outsideOutputs, label).toEqual([])

    const forbiddenOutputImports: Array<string> = []

    for (const [output, info] of Object.entries(bundle.meta.outputs)) {
      for (const imported of info.imports) {
        if (isLocalMetaPath(bundle.meta.outputs, imported.path)) {
          const realTarget = yield* realPathOrSelf(
            yield* resolveMetaImport(bundle.meta.outputs, bundle.outdir, output, imported.path)
          )

          if (!isInside(realTarget, realOutdir)) {
            forbiddenOutputImports.push(`${output} -> ${imported.path}`)
          }
        } else if (!isAllowedRuntimeExternal(imported.path)) {
          forbiddenOutputImports.push(`${output} -> ${imported.path}`)
        }
      }
    }

    expect(forbiddenOutputImports, label).toEqual([])

    const emittedNames = bundle.files.map(({ file }) => file)

    for (const entry of entrypoints) {
      expect(emittedNames, label).toContain(entry.replace(/\.ts$/, ".js"))
    }

    const forbiddenBundleSpecifiers: Array<string> = []
    const foundForbiddenTokens: Array<string> = []
    const tokens = [...FORBIDDEN_TOKENS, ...extraForbiddenTokens]

    for (const { contents, file } of bundle.files) {
      const full = path.join(bundle.outdir, file)

      for (const specifier of bundleSpecifiersOf(contents)) {
        if (specifier.startsWith(".")) {
          if (!isInside(path.resolve(path.dirname(full), specifier), bundle.outdir)) {
            forbiddenBundleSpecifiers.push(`${file} -> ${specifier}`)
          }
        } else if (!isAllowedRuntimeExternal(specifier)) {
          forbiddenBundleSpecifiers.push(`${file} -> ${specifier}`)
        }
      }

      for (const token of tokens) {
        if (contents.includes(token)) foundForbiddenTokens.push(`${file}: ${token}`)
      }
    }

    expect(forbiddenBundleSpecifiers, label).toEqual([])
    expect(foundForbiddenTokens, label).toEqual([])
  }
)

describe("@measuredintelligence/api boundary", () => {
  layer(NodeServices.layer, { timeout: "60 seconds" })((it) => {
    it.effect(
      "bundles every exported entrypoint with only non-sql/non-crypto effect externals, zero forbidden runtime tokens, and mutation invariance",
      () =>
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const entrypoints = yield* exportedEntrypoints

          expect(entrypoints).toContain("index.ts")
          expect(entrypoints).toContain("cli.ts")
          expect(entrypoints).toContain("report.ts")

          const hasCore = yield* fs.exists(path.join(repoRoot, "packages/core"))

          const active = (modules: ReadonlyArray<string>): ReadonlyArray<string> =>
            hasCore ? modules : modules.filter((module) => !module.startsWith("packages/core/"))

          const invariantModules = active(INVARIANT_MODULES)

          const checkedModules = [
            ...new Set([
              ...invariantModules,
              ...active(Object.values(EXTRA_INVARIANT_BY_ENTRYPOINT).flat()),
              ...REACHABLE_MODULES
            ])
          ]

          for (const module of checkedModules) {
            expect(yield* fs.exists(path.join(repoRoot, module)), `${module} must exist`).toBe(true)
          }

          const allBundle = yield* bundleEntrypoints(entrypoints, Option.none())
          yield* verifyBundleBoundary("all exports", entrypoints, allBundle, [], true)

          for (const entrypoint of ["index.ts", "cli.ts", "report.ts"] as const) {
            const baseline = yield* bundleEntrypoints([entrypoint], Option.none())

            yield* verifyBundleBoundary(
              entrypoint,
              [entrypoint],
              baseline,
              FORBIDDEN_BY_ENTRYPOINT[entrypoint],
              entrypoint !== "report.ts"
            )

            const invariantRuns = yield* Effect.forEach(
              [...invariantModules, ...active(EXTRA_INVARIANT_BY_ENTRYPOINT[entrypoint])],
              (module) =>
                Effect.map(
                  bundleEntrypoints([entrypoint], Option.some(module)),
                  ({ combined }) => ({ module, combined })
                ),
              { concurrency: "unbounded" }
            )

            for (const { combined, module } of invariantRuns) {
              expect(combined, `${entrypoint} bundle must not depend on ${module}`).toBe(baseline.combined)
            }

            const reachableRuns = yield* Effect.forEach(
              REACHABLE_MODULES,
              (module) =>
                Effect.map(
                  bundleEntrypoints([entrypoint], Option.some(module)),
                  ({ combined }) => ({ module, combined })
                ),
              { concurrency: "unbounded" }
            )

            for (const { combined, module } of reachableRuns) {
              expect(combined, `${entrypoint} bundle must depend on ${module}`).not.toBe(baseline.combined)
            }
          }
        }),
      60_000
    )

    it.effect(
      "emits clean declarations with types: [], and BFS from every exported entrypoint stays inside allowed externals",
      () =>
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const entrypoints = yield* exportedEntrypoints

          expect(entrypoints).toContain("index.ts")
          expect(entrypoints).toContain("cli.ts")
          expect(entrypoints).toContain("report.ts")

          const emitted = yield* fs.makeTempDirectoryScoped({ prefix: "ambral-api-dts-" })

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

          const diagnostics = `${checked.stdout}${checked.stderr}`
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== "" && !/:\s*suggestion\s+TS\d+:/.test(line))

          expect(diagnostics).toEqual([])
          expect(checked.exitCode).toBe(0)

          const emittedSrc = path.join(emitted, "src")
          const visited = new Set<string>()
          const queue = entrypoints.map(toDeclarationPath)
          const forbiddenDeclarations: Array<string> = []

          while (queue.length > 0) {
            const rel = queue.shift()!

            if (visited.has(rel)) continue
            visited.add(rel)

            const full = path.join(emittedSrc, rel)
            const contents = yield* fs.readFileString(full)

            for (const specifier of declarationSpecifiersOf(contents)) {
              if (specifier.startsWith(".")) {
                const resolved = path.resolve(path.dirname(full), specifier)

                if (!isInside(resolved, emittedSrc)) {
                  forbiddenDeclarations.push(`${rel} -> ${specifier}`)
                  continue
                }

                const target = toDeclarationPath(normalize(path.relative(emittedSrc, resolved)))

                if (!visited.has(target)) queue.push(target)
              } else if (specifier === "effect/sql") {
                if (!SQL_TYPE_ONLY_DECLARATIONS.has(rel) || !hasOnlyTypeOnlySqlImports(contents)) {
                  forbiddenDeclarations.push(`${rel} -> ${specifier}`)
                }
              } else if (!isAllowedDeclarationExternal(specifier)) {
                forbiddenDeclarations.push(`${rel} -> ${specifier}`)
              }
            }
          }

          expect(visited.has("index.d.ts")).toBe(true)
          expect(visited.has("cli.d.ts")).toBe(true)
          expect(visited.has("report.d.ts")).toBe(true)

          for (const sqlFile of SQL_TYPE_ONLY_DECLARATIONS) {
            expect(visited.has(sqlFile), `exported declarations should reach ${sqlFile}`).toBe(true)
          }

          expect(forbiddenDeclarations).toEqual([])
        }).pipe(Effect.scoped),
      60_000
    )
  })
})
