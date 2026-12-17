import {
  Effect,
  JsonSchema,
  Match,
  Option,
  Predicate,
  Result,
  Schema,
  type SchemaAST,
  type SchemaIssue,
  SchemaRepresentation
} from "effect"
import * as ModelOutput from "../internal/modelOutput.ts"
import type * as Message from "../Verifiers/Message.ts"
import type * as Response from "../Verifiers/Response.ts"
import * as Tool from "../Verifiers/Tool.ts"
import type * as Settings from "./Settings.ts"

export const Constraint = Schema.TaggedUnion({
  Tool: { name: Tool.Name },
  Output: {},
  ToolChoice: { name: Schema.optional(Tool.Name) }
}).annotate({ identifier: "AnswerCheckConstraint" })

export type Constraint = typeof Constraint.Type

export const Issue = Schema.String.pipe(Schema.brand("AnswerCheckIssue")).annotate({ identifier: "AnswerCheckIssue" })

export type Issue = typeof Issue.Type

export const Violation = Schema.TaggedUnion({
  NotJson: { constraint: Constraint },
  OffSchema: { constraint: Constraint, issue: Issue },
  NotCalled: { constraint: Constraint }
}).annotate({ identifier: "AnswerCheckViolation" })

export type Violation = typeof Violation.Type

const Unchecked = Schema.Struct({
  constraint: Constraint,
  reason: Issue
}).annotate({ identifier: "AnswerCheckUnchecked" })

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const ViolationCount = count.pipe(Schema.brand("AnswerCheckViolationCount")).annotate({
  identifier: "AnswerCheckViolationCount"
})

export type ViolationCount = typeof ViolationCount.Type

export const UncheckedCount = count.pipe(Schema.brand("AnswerCheckUncheckedCount")).annotate({
  identifier: "AnswerCheckUncheckedCount"
})

export type UncheckedCount = typeof UncheckedCount.Type

export const HeldCount = count.pipe(Schema.brand("AnswerCheckHeldCount")).annotate({
  identifier: "AnswerCheckHeldCount"
})

export type HeldCount = typeof HeldCount.Type

export const Checked = Schema.Struct({
  violations: Schema.Array(Violation),
  unchecked: Schema.Array(Unchecked),
  held: HeldCount
}).annotate({ identifier: "AnswerCheck" })

export type Checked = typeof Checked.Type

export const found = (checked: Checked): boolean => checked.violations.length > 0 || checked.unchecked.length > 0

export interface Asked {
  readonly tools: ReadonlyMap<string, Schema.JsonObject>
  readonly output: Schema.JsonObject | undefined
  readonly forced: Settings.ToolMode | undefined
}

const isStrict = (tool: Tool.Tool): boolean => tool.strict === true && (tool.type ?? "function") === "function"

const ANY_OBJECT: Schema.JsonObject = { type: "object" }

export const asked = (tools: ReadonlyArray<Tool.Tool>, settings: Option.Option<Settings.Settings>): Asked => ({
  tools: new Map(tools.flatMap((tool) => isStrict(tool) ? [[tool.name, tool.parameters ?? {}] as const] : [])),
  output: Option.getOrUndefined(
    Option.flatMap(Option.flatMapNullishOr(settings, ({ output }) => output), (output) =>
      Match.valueTags(output, {
        Json: ({ schema, strict }) => strict ? Option.some<Schema.JsonObject>(schema) : Option.none(),
        JsonObject: () => Option.some(ANY_OBJECT)
      }))
  ),
  forced: Option.getOrUndefined(
    Option.filter(
      Option.flatMapNullishOr(settings, ({ toolChoice }) => toolChoice?.mode),
      (mode) => Match.valueTags(mode, { Auto: () => false, None: () => false, Required: () => true, Tool: () => true })
    )
  )
})

const PATH_KEY = /\[("(?:[^"\\]|\\.)*"|\d+)\]/g

// oxlint-disable-next-line ambral/no-json-codec-alias -- Effect's `fromJsonSchemaDocument` throws a plain `Error` with no structured path API, so `pointerOf` decodes the `JSON.stringify` path key tokens from `error.message`
const decodeKey = Schema.decodeOption(Schema.fromJsonString(Schema.Union([Schema.String, Schema.Finite])))

const escaped = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1")

// Effect's translation error ends `\n  at ["schema"]…` or `at ["definitions"]…`, where draft-07's definitions sit too:
// https://github.com/Effect-TS/effect/blob/effect@4.1.4/packages/effect/src/internal/errors.ts#L4-L9,
// https://github.com/Effect-TS/effect/blob/effect@4.1.4/packages/effect/src/internal/schema/fromJsonSchemaDocument.ts#L434-L435
const pointerOf = (message: string): string => {
  const line = message.split("\n").findLast((each) => each.trimStart().startsWith("at ")) ?? ""
  const keys = [...line.matchAll(PATH_KEY)].flatMap(([, key = ""]) => Option.toArray(decodeKey(key)))
  const [root, ...rest] = keys.map(String)
  const within = root === "definitions" ? ["$defs", ...rest] : rest

  return `#${within.map((key) => `/${escaped(key)}`).join("")}`
}

const decodeThrown = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }))

const reasonOf = (thrown: Option.Option<{ readonly message: string }>): Issue =>
  Issue.make(
    `can't be translated at ${Option.match(thrown, { onNone: () => "#", onSome: (t) => pointerOf(t.message) })}`
  )

const isDraft07 = (schema: Schema.JsonObject): boolean => {
  const dialect = schema["$schema"]

  return (Predicate.isString(dialect) && dialect.includes("draft-07")) ||
    (schema["definitions"] !== undefined && schema["$defs"] === undefined)
}

const compile = (schema: Schema.JsonObject): Result.Result<Schema.Codec<Schema.Json>, Issue> =>
  Result.try({
    try: () => {
      const document = isDraft07(schema)
        ? JsonSchema.fromSchemaDraft07(schema)
        : JsonSchema.fromSchemaDraft2020_12(schema)

      return Schema.make<Schema.Codec<Schema.Json>>(
        SchemaRepresentation.fromJsonSchemaDocument(document, { patterns: "ignore" }).ast
      )
    },
    catch: (thrown) => reasonOf(decodeThrown(thrown))
  })

const EXPECTED: Partial<Record<SchemaAST.AST["_tag"], string>> = {
  String: "string",
  TemplateLiteral: "string",
  Number: "number",
  Boolean: "boolean",
  Null: "null",
  Objects: "object",
  Arrays: "array",
  Literal: "its one allowed value",
  Enum: "one of its allowed values",
  Union: "one of its allowed values"
}

interface Failure {
  readonly path: ReadonlyArray<PropertyKey>
  readonly kind: string
}

const failuresOf = (issue: SchemaIssue.Issue, path: ReadonlyArray<PropertyKey>): ReadonlyArray<Failure> =>
  Match.valueTags(issue, {
    Pointer: (pointer) => failuresOf(pointer.issue, [...path, ...pointer.path]),
    Encoding: (encoding) => failuresOf(encoding.issue, path),
    Composite: (composite) => composite.issues.flatMap((each) => failuresOf(each, path)),
    AnyOf: (anyOf) =>
      anyOf.issues.length > 0
        ? anyOf.issues.flatMap((each) => failuresOf(each, path))
        : [{ path, kind: "Expected one of its allowed values" }],
    Filter: () => [{ path, kind: "Invalid value" }],
    InvalidValue: () => [{ path, kind: "Invalid value" }],
    InvalidType: ({ ast }) => [{ path, kind: `Expected ${EXPECTED[ast._tag] ?? "another type"}` }],
    MissingKey: () => [{ path, kind: "Missing key" }],
    UnexpectedKey: () => [{ path, kind: "Unexpected key" }],
    OneOf: () => [{ path, kind: "Matches more than one alternative" }],
    Forbidden: () => [{ path, kind: "Forbidden" }]
  })

const ISSUES_SHOWN = 3

const render = (issue: SchemaIssue.Issue): Issue => {
  const failures = failuresOf(issue, [])

  const shown = failures.slice(0, ISSUES_SHOWN).map(({ kind, path }) => {
    const at = path.map(String).join(".")

    return at === "" ? kind : `${at}: ${kind}`
  })

  const more = failures.length > ISSUES_SHOWN ? [`and ${failures.length - ISSUES_SHOWN} more`] : []

  return Issue.make([...shown, ...more].join("; "))
}

interface Verdict {
  readonly violation?: Violation | undefined
  readonly unchecked?: typeof Unchecked.Type | undefined
  readonly held: boolean
}

const parseJson = ModelOutput.decode(Schema.Json)

const fitting = (
  constraint: Constraint,
  compiled: Result.Result<Schema.Codec<Schema.Json>, Issue>,
  text: string
): Verdict =>
  Result.match(parseJson(text), {
    onFailure: () => ({ violation: Violation.cases.NotJson.make({ constraint }), held: true }),
    onSuccess: (json) =>
      Result.match(compiled, {
        onFailure: (reason) => ({ unchecked: { constraint, reason }, held: false }),
        onSuccess: (schema) =>
          Result.match(Schema.decodeResult(schema)(json, { errors: "all", onExcessProperty: "error" }), {
            onFailure: ({ issue }) => ({
              violation: Violation.cases.OffSchema.make({ constraint, issue: render(issue) }),
              held: true
            }),
            onSuccess: () => ({ held: true })
          })
      })
  })

const forcing = (forced: Settings.ToolMode, calls: ReadonlyArray<Message.ToolCall>): Verdict => {
  const name = Match.valueTags(forced, {
    Auto: () => undefined,
    None: () => undefined,
    Required: () => undefined,
    Tool: (tool) => tool.name
  })

  const called = name === undefined ? calls.length > 0 : calls.some((call) => call.name === name)
  const constraint = Constraint.cases.ToolChoice.make({ name })

  return { violation: called ? undefined : Violation.cases.NotCalled.make({ constraint }), held: true }
}

export const check = (
  asking: Asked,
  answer: Message.Assistant,
  finish: Option.Option<Response.FinishReason>
): Checked => {
  const calls = answer.tool_calls ?? []
  const compiled = new Map<string, Result.Result<Schema.Codec<Schema.Json>, Issue>>()

  const called = calls.flatMap((call) => {
    const parameters = call.type === "custom" ? undefined : asking.tools.get(call.name)

    if (parameters === undefined) return []
    const schema = compiled.get(call.name) ?? compile(parameters)
    compiled.set(call.name, schema)

    return [fitting(Constraint.cases.Tool.make({ name: call.name }), schema, call.arguments)]
  })

  const calling = calls.length > 0 || Option.contains(finish, "tool_calls")

  const said = asking.output === undefined || calling
    ? []
    : [fitting(Constraint.cases.Output.make({}), compile(asking.output), answer.content ?? "")]

  const forced = asking.forced === undefined ? [] : [forcing(asking.forced, calls)]
  const verdicts = [...called, ...said, ...forced]

  return {
    violations: verdicts.flatMap(({ violation }) => violation === undefined ? [] : [violation]),
    unchecked: verdicts.flatMap(({ unchecked }) => unchecked === undefined ? [] : [unchecked]),
    held: HeldCount.make(verdicts.filter(({ held }) => held).length)
  }
}

export const finished = (reason: Option.Option<Response.FinishReason>): boolean =>
  Option.exists(reason, (said) => said === "stop" || said === "tool_calls")

type About = Readonly<Record<string, string | number | undefined>>

export const log = (checked: Checked, about: About): Effect.Effect<void> =>
  Effect.all([
    checked.violations.length === 0 ? Effect.void : Effect.logWarning(
      "An answer broke constraints its request asked for",
      {
        violations: checked.violations.map(({ _tag, constraint }) => ({ kind: _tag, constraint: constraint._tag })),
        held: checked.held
      }
    ),
    checked.unchecked.length === 0 ? Effect.void : Effect.logInfo(
      "An answer's constraints couldn't be checked",
      { unchecked: checked.unchecked.map(({ constraint }) => constraint._tag), held: checked.held }
    )
  ], { discard: true }).pipe(Effect.annotateLogs(about))
