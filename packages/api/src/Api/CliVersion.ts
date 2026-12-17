import { Option, Schema } from "effect"
import * as LegacyBrand from "../LegacyBrand.ts"
import * as Semver from "../Semver.ts"

export const header = LegacyBrand.headers.cliVersion.current

export const minimumHeader = LegacyBrand.headers.cliMinimum.current

export const Version = Schema.String.check(
  Schema.makeFilter((version) => Option.isSome(Semver.parse(version)) || "a semantic version")
).pipe(Schema.brand("CliVersion")).annotate({ identifier: "CliVersion" })

export type Version = typeof Version.Type

export class Outdated extends Schema.TaggedError<Outdated>()("CliOutdated", {
  minimum: Version
}, { httpApiStatus: 426 }) {}
