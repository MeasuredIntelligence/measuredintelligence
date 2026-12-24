import { Array as Arr, Formatter, Match, Option, Predicate, Result, Schema, SchemaAST, SchemaIssue } from "effect"
import type * as Tool from "../internal/verifiersTool.ts"
import { EnvConfig } from "./Env.ts"
import * as ReplayConfig from "./ReplayConfig.ts"

export const Issue = Schema.Struct({
  path: Schema.String,
  message: Schema.String
}).annotate({ identifier: "ScoringIssue" })

export type Issue = typeof Issue.Type

export class Invalid extends Schema.TaggedError<Invalid>()("ScoringInvalid", {
  issues: Schema.NonEmptyArray(Issue)
}, { httpApiStatus: 400 }) {}

export const pathOf = (path: ReadonlyArray<PropertyKey>): string =>
  path.reduce<string>((at, key) => {
    if (Predicate.isNumber(key)) return `${at}[${key}]`

    const name = String(key)

    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) return `${at}[${JSON.stringify(name)}]`

    return at === "" ? name : `${at}.${name}`
  }, "")

const standard = SchemaIssue.makeFormatterStandardSchemaV1()

const literalsOf = (ast: SchemaAST.AST): Option.Option<ReadonlyArray<SchemaAST.LiteralValue>> => {
  if (SchemaAST.isLiteral(ast)) return Option.some([ast.literal])

  if (!SchemaAST.isUnion(ast)) return Option.none()

  return Option.map(Option.all(ast.types.map(literalsOf)), (members) => members.flat())
}

const alternativesOf = (ast: SchemaAST.AST): Option.Option<ReadonlyArray<string>> => {
  const expected = ast.annotations?.expected

  if (Predicate.isString(expected)) return Option.some([expected])

  if (SchemaAST.isLiteral(ast)) return Option.some([Formatter.format(ast.literal)])

  if (!SchemaAST.isUnion(ast)) return Option.none()

  return Option.map(Option.all(ast.types.map(alternativesOf)), (members) => members.flat())
}

const expected = (alternatives: ReadonlyArray<string>, got: string): string => {
  const each = Arr.dedupe(alternatives)
  const listed = each.length < 2 ? each.join("") : `${each.slice(0, -1).join(", ")} or ${each.at(-1)}`

  return `Expected ${listed}, got ${got}`
}

const mismatch = (issue: SchemaIssue.Issue): boolean =>
  Match.value(issue).pipe(
    Match.tags({
      AnyOf: ({ ast }) => Option.isSome(alternativesOf(ast)),
      InvalidType: ({ ast }) => Option.isSome(alternativesOf(ast))
    }),
    Match.orElse(() => false)
  )

const literalsAt = (member: SchemaAST.Objects, key: PropertyKey) => {
  const property = member.propertySignatures.find((each) => each.name === key)

  return property === undefined ? Option.none() : literalsOf(property.type)
}

const discriminatorOf = (
  ast: SchemaAST.AST
): Option.Option<{ readonly key: PropertyKey; readonly literals: ReadonlyArray<SchemaAST.LiteralValue> }> => {
  if (!SchemaAST.isUnion(ast) || !ast.types.every(SchemaAST.isObjects)) return Option.none()

  for (const { name: key } of ast.types[0]?.propertySignatures ?? []) {
    const each = Option.all(ast.types.map((member) => literalsAt(member, key)))

    if (Option.isSome(each)) return Option.some({ key, literals: each.value.flat() })
  }

  return Option.none()
}

const keysOf = (member: SchemaAST.Objects) => member.propertySignatures.map(({ name }) => name)

const membersNamed = (anyOf: SchemaIssue.AnyOf): ReadonlyArray<SchemaAST.AST> => {
  const members = anyOf.ast.types.filter(SchemaAST.isObjects)

  if (!SchemaIssue.hasInput(anyOf) || members.length < anyOf.ast.types.length) return []

  const input = anyOf.input

  if (!Predicate.isObject(input)) return []

  return members.filter((member) =>
    keysOf(member).some((key) =>
      Object.hasOwn(input, key) && members.every((other) => other === member || !keysOf(other).includes(key))
    )
  )
}

const located = (issue: SchemaIssue.Issue, path: ReadonlyArray<PropertyKey>): ReadonlyArray<Issue> => {
  const formattedByEffect = () =>
    standard(issue).issues.map((each) => ({
      path: pathOf([
        ...path,
        ...(each.path ?? []).map((segment) => Predicate.isPropertyKey(segment) ? segment : segment.key)
      ]),
      message: each.message
    }))

  const leaf = (ast: SchemaAST.AST): Option.Option<ReadonlyArray<Issue>> => {
    const message = ast.annotations?.message

    if (Predicate.isString(message)) return Option.some([{ path: pathOf(path), message }])

    if (!SchemaIssue.hasInput(issue)) return Option.none()

    const discriminator = discriminatorOf(ast)

    if (Option.isSome(discriminator) && Predicate.isObject(issue.input)) {
      const { key, literals } = discriminator.value
      const at = pathOf([...path, key])

      return Option.some(
        Object.hasOwn(issue.input, key) ?
          [{
            path: at,
            message: expected(literals.map((literal) => Formatter.format(literal)), Formatter.format(issue.input[key]))
          }] :
          [{ path: at, message: "Missing key" }]
      )
    }

    const { input } = issue

    return Option.map(
      alternativesOf(ast),
      (alternatives) => [{ path: pathOf(path), message: expected(alternatives, Formatter.format(input)) }]
    )
  }

  return Match.value(issue).pipe(
    Match.tag("Pointer", (pointer) => located(pointer.issue, [...path, ...pointer.path])),
    Match.tag("Composite", (composite) => composite.issues.flatMap((each) => located(each, path))),
    Match.tag("Encoding", (encoding) => located(encoding.issue, path)),
    Match.tag("AnyOf", (anyOf) => {
      const named = membersNamed(anyOf)
      const mixed = anyOf.ast.annotations?.mixedForms

      if (named.length > 1 && Predicate.isString(mixed)) return [{ path: pathOf(path), message: mixed }]

      const member = named.length === 1 ? named[0] : undefined
      const own = anyOf.issues.filter((each) => "ast" in each && each.ast === member)
      const issues = Arr.isReadonlyArrayNonEmpty(own) ? own : anyOf.issues

      return Option.getOrElse(
        issues.every(mismatch) ? leaf(anyOf.ast) : Option.none(),
        () => Arr.isReadonlyArrayNonEmpty(issues) ? issues.flatMap((each) => located(each, path)) : formattedByEffect()
      )
    }),
    Match.tag("InvalidType", (invalid) => Option.getOrElse(leaf(invalid.ast), formattedByEffect)),
    Match.orElse(formattedByEffect)
  )
}

export const issuesOf = (error: Schema.SchemaError): Arr.NonEmptyReadonlyArray<Issue> => {
  const issues = located(error.issue, [])

  return Arr.isReadonlyArrayNonEmpty(issues) ? issues : [{ path: "", message: error.message }]
}

const decodeConfig = Schema.decodeUnknownResult(EnvConfig, {
  errors: "all",
  onExcessProperty: "error",
  reportInput: true
})

export const decode = (file: unknown): Result.Result<EnvConfig, Invalid> =>
  decodeConfig(file).pipe(Result.mapError((error) => new Invalid({ issues: issuesOf(error) })))

export const warnings = (config: EnvConfig): ReadonlyArray<Issue> =>
  [
    ...ReplayConfig.uncounted(config),
    ...ReplayConfig.unreachable(config),
    ...ReplayConfig.ungraded(config),
    ...ReplayConfig.negated(config)
  ].map(({ message, path }) => ({
    path: pathOf(path),
    message
  }))

export interface Tools {
  readonly called: ReadonlySet<Tool.Name>
  readonly offered: ReadonlySet<Tool.Name>
}

const TOOL_PREVIEW = 8

const previewTools = (names: ReadonlySet<Tool.Name>): string => {
  const sorted = [...names].toSorted()
  const shown = sorted.slice(0, TOOL_PREVIEW).map((name) => `\`${name}\``).join(", ")

  return sorted.length > TOOL_PREVIEW ? `${shown}, … (+${sorted.length - TOOL_PREVIEW} more)` : shown
}

export const unknownTools = (named: ReadonlyArray<ReplayConfig.NamedTool>, tools: Tools): Array<Issue> => {
  const sides: Record<
    ReplayConfig.NamedTool["on"],
    { readonly names: ReadonlySet<Tool.Name>; readonly does: string; readonly label: string }
  > = {
    baseline: { names: tools.called, does: "calls", label: "called" },
    reply: { names: tools.offered, does: "offers", label: "offered" }
  }

  return named.flatMap(({ on, path, tool }) => {
    const side = sides[on]

    if (side.names.has(tool)) return []

    if (side.names.size === 0) {
      const message = Match.value(on).pipe(
        Match.when("reply", () =>
          tools.called.has(tool)
            ? `No task in this taskset records offered tools, so \`${tool}\` can't match on \`reply\` (traces call \`${tool}\` without recorded tool definitions: use \`on: "baseline"\` or \`tools: "any"\`)`
            : tools.called.size > 0
            ? `No task in this taskset records offered tools, so \`${tool}\` can't match on \`reply\` (called: ${
              previewTools(tools.called)
            }; use \`on: "baseline"\` with a called tool or \`tools: "any"\`)`
            : `No task in this taskset records offered tools or tool calls, so \`${tool}\` can't match on \`reply\` (use \`tools: "any"\` or omit \`turns.tools\`)`),
        Match.when("baseline", () => `No task in this taskset calls any tool, so \`${tool}\` won't match`),
        Match.exhaustive
      )

      return [{ path: pathOf(path), message }]
    }

    return [{
      path: pathOf(path),
      message: `No task in this taskset ${side.does} \`${tool}\` (${side.label}: ${previewTools(side.names)})`
    }]
  })
}
