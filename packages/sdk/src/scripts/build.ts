import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as path from "node:path"
import { noticesOf, noticesText } from "../../../../scripts/third-party-notices.ts"
import { specifiersOf } from "./Declarations.ts"

const packageRoot = path.join(import.meta.dirname, "../..")

const src = path.join(packageRoot, "src")

const repoRoot = path.join(packageRoot, "../..")

const entrypoints = ["index.ts", "vitest/Test.ts", "vitest/Setup.ts", "vitest/Config.ts"]

export const bundling = {
  entrypoints: entrypoints.map((entry) => path.join(src, entry)),
  root: src,
  target: "node",
  format: "esm",
  splitting: true,
  external: ["vitest", "vitest/*"]
} satisfies Omit<Bun.BuildConfig, "outdir">

const PEERS = new Set(["vitest", "vitest/node", "@types/node"])

class BuildError extends Schema.TaggedError<BuildError>()("BuildError", { message: Schema.String }) {}

const run = Effect.fnUntraced(function*(command: string, args: ReadonlyArray<string>) {
  const handle = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).spawn(
    ChildProcess.make(command, args, { cwd: repoRoot })
  )

  const text = (stream: typeof handle.stdout) => Stream.mkString(Stream.decodeText(stream))

  const [stdout, stderr, exitCode] = yield* Effect.all([text(handle.stdout), text(handle.stderr), handle.exitCode], {
    concurrency: "unbounded"
  })

  if (exitCode !== 0) return yield* new BuildError({ message: `${command} failed:\n${stdout}${stderr}` })
}, Effect.scoped)

const keepDeclarations = Effect.fnUntraced(function*(emitted: string, out: string) {
  const fs = yield* FileSystem.FileSystem
  const declared = path.join(emitted, path.relative(repoRoot, src))
  const pending = entrypoints.map((entry) => entry.replace(/\.ts$/, ".d.ts"))
  const kept = new Set<string>()

  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (kept.has(file)) continue

    kept.add(file)

    const declaration = (yield* fs.readFileString(path.join(declared, file))).replace(
      /("\.{1,2}\/[^"]*)\.ts"/g,
      `$1.js"`
    )

    for (const specifier of specifiersOf(declaration)) {
      if (!specifier.startsWith(".")) {
        if (PEERS.has(specifier)) continue

        return yield* new BuildError({
          message: `${file} imports ${specifier}, outside the package: declare what it names in a module of the ` +
            "package's that imports nothing (`Suite.ts`)."
        })
      }

      const imported = path.join(path.dirname(file), specifier.replace(/\.js$|(?<!\.d)\.ts$/, ".d.ts"))

      if (imported.startsWith("..")) {
        return yield* new BuildError({ message: `${file} imports ${specifier}, outside the package's sources.` })
      }

      pending.push(imported)
    }

    yield* fs.makeDirectory(path.dirname(path.join(out, file)), { recursive: true })
    yield* fs.writeFileString(path.join(out, file), declaration)
  }
})

const build = Effect.fnUntraced(function*(out: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(out, { recursive: true, force: true })

  const built = yield* Effect.promise(() => Bun.build({ ...bundling, outdir: out, metafile: true }))

  if (!built.success) return yield* new BuildError({ message: built.logs.join("\n") })

  const notices = yield* Effect.try({
    try: () => noticesOf(Object.keys(built.metafile?.inputs ?? {}), process.cwd()),
    catch: (error) => new BuildError({ message: String(error) })
  })

  yield* fs.writeFileString(path.join(out, "THIRD_PARTY_NOTICES"), noticesText("measuredintelligence", notices))

  const emitted = yield* fs.makeTempDirectoryScoped({ prefix: "measuredintelligence-declarations-" })

  yield* run(path.join(repoRoot, "node_modules/.bin/tsc"), [
    "-p",
    path.join(packageRoot, "tsconfig.build.json"),
    "--outDir",
    emitted
  ])

  yield* keepDeclarations(emitted, out)
  yield* Console.log(`Built measuredintelligence into ${out}.`)
}, Effect.scoped)

if (import.meta.main) {
  const flag = process.argv.indexOf("--outdir")
  const out = path.resolve(flag === -1 ? path.join(packageRoot, "dist") : process.argv[flag + 1] ?? "")

  build(out).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
}
