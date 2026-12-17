import { Schema } from "effect"
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"

export const PERMISSIVE: ReadonlySet<string> = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MIT"
])

export interface Notice {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly text: string
}

const Manifest = Schema.Struct({
  name: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String)
})

const Metafile = Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Unknown) })

const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest))

const decodeMetafile = Schema.decodeUnknownSync(Schema.fromJsonString(Metafile))

const packageRootOf = (file: string): string => {
  for (let directory = dirname(file); directory !== dirname(directory); directory = dirname(directory)) {
    const manifest = join(directory, "package.json")

    if (existsSync(manifest) && decodeManifest(readFileSync(manifest, "utf8")).name !== undefined) return directory
  }

  throw new Error(`No package.json names the package ${file} belongs to.`)
}

const licenseTextOf = (root: string): string | undefined => {
  const file = readdirSync(root).sort().find((name) => /^(licen[cs]e|copying)(\.[a-z]+)?$/i.test(name))

  return file === undefined ? undefined : readFileSync(join(root, file), "utf8").trim()
}

export const noticesOf = (inputs: ReadonlyArray<string>, cwd: string): ReadonlyArray<Notice> => {
  const roots = new Set(
    inputs.flatMap((input) => {
      const file = resolve(cwd, input)

      return file.split(sep).includes("node_modules") ? [packageRootOf(file)] : []
    })
  )

  const notices = [...roots].map((root): Notice => {
    const { license, name = root, version = "" } = decodeManifest(readFileSync(join(root, "package.json"), "utf8"))
    const text = licenseTextOf(root)

    if (license === undefined || !PERMISSIVE.has(license)) {
      throw new Error(`${name}@${version} is licensed ${license ?? "by no license field"}, which isn't one we bundle.`)
    }

    if (text === undefined) throw new Error(`${name}@${version} ships no license file to give its notice.`)

    return { name, version, license, text }
  })

  const unique = new Map(notices.map((notice) => [`${notice.name}@${notice.version}`, notice]))

  return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
}

export const noticesText = (product: string, notices: ReadonlyArray<Notice>): string =>
  [
    `${product} bundles the following third-party packages, each under its own license, reproduced here.`,
    ...notices.map(({ license, name, text, version }) =>
      `\n${"-".repeat(80)}\n\n${name}@${version} (${license})\n\n${text}`
    )
  ].join("\n") + "\n"

if (import.meta.main) {
  const [metafile, out] = process.argv.slice(2)

  if (metafile === undefined || out === undefined) {
    throw new Error("Usage: bun scripts/third-party-notices.ts <metafile> <out>")
  }

  const product = decodeManifest(readFileSync("package.json", "utf8")).name ?? "This package"
  const { inputs } = decodeMetafile(readFileSync(metafile, "utf8"))

  writeFileSync(out, noticesText(product, noticesOf(Object.keys(inputs), process.cwd())))
  rmSync(metafile)
}
