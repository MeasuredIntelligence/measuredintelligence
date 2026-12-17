/** Semantic versions (https://semver.org), ranked by their precedence. */
import { Option, Order, Predicate } from "effect"

export interface Semver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly pre: ReadonlyArray<string | number> | undefined
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/

export const parse = (version: string): Option.Option<Semver> =>
  Option.map(Option.fromNullishOr(SEMVER.exec(version)), ([, major, minor, patch, pre]) => ({
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    pre: pre?.split(".").map((identifier) => /^\d+$/.test(identifier) ? Number(identifier) : identifier)
  }))

const identifiers = Order.make<string | number>((self, that) =>
  Predicate.isNumber(self) && Predicate.isNumber(that)
    ? Order.Number(self, that)
    : Predicate.isNumber(self)
    ? -1
    : Predicate.isNumber(that)
    ? 1
    : Order.String(self, that)
)

const preReleases = Order.make<ReadonlyArray<string | number> | undefined>((self, that) =>
  self === undefined ? 1 : that === undefined ? -1 : Order.Array(identifiers)(self, that)
)

export const precedence: Order.Order<Semver> = Order.Struct({
  major: Order.Number,
  minor: Order.Number,
  patch: Order.Number,
  pre: preReleases
})

export const isRelease = (version: Semver): boolean => version.pre === undefined

export const releases = (
  published: ReadonlyArray<string>
): ReadonlyArray<{ readonly name: string; readonly version: Semver }> =>
  published
    .flatMap((name) =>
      Option.match(Option.filter(parse(name), isRelease), {
        onNone: () => [],
        onSome: (version) => [{ name, version }]
      })
    )
    .toSorted((self, that) => precedence(self.version, that.version))

export const standing = (version: Semver, published: ReadonlyArray<string>): "unreleased" | "released" | "behind" => {
  const newest = releases(published).at(-1)
  const order = newest === undefined ? 1 : precedence(version, newest.version)

  return order > 0 ? "unreleased" : order === 0 ? "released" : "behind"
}
