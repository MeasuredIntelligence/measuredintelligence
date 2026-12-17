import {
  Array as Arr,
  Effect,
  Match,
  Option,
  Predicate,
  Schema,
  SchemaGetter,
  SchemaIssue,
  SchemaTransformation
} from "effect"
import * as PythonJson from "./internal/pythonJson.ts"

export const BooleanText = Schema.Literals(["true", "false"]).pipe(
  Schema.decodeTo(
    Schema.Boolean,
    SchemaTransformation.transform({ decode: (text) => text === "true", encode: (flag) => flag ? "true" : "false" })
  )
)

type IsIndex<K> = string extends K ? true : number extends K ? true : false

type Draft<A> =
  & { readonly [K in keyof A as IsIndex<K> extends true ? never : {} extends Pick<A, K> ? never : K]: A[K] }
  & { readonly [K in keyof A as IsIndex<K> extends true ? K : {} extends Pick<A, K> ? K : never]?: A[K] | undefined }

export const compact = <A extends object>(draft: Draft<A>): A =>
  // SAFETY: `Draft<A>` is `A` except that optional fields may hold `undefined`, and those keys are dropped.
  Object.fromEntries(Object.entries(draft).filter(([, field]) => field !== undefined)) as A

export const isJsonObject = (value: Schema.Json | undefined): value is Schema.JsonObject => Predicate.isObject(value)

export const canonicalJson = (value: Schema.Json): string => PythonJson.dumps(PythonJson.fromJson(value))

export const loose = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.StructWithRest(Schema.Struct(fields), [Schema.Record(Schema.String, Schema.Json)])

export interface Undeclared {
  readonly path: string
  readonly input: unknown
}

export const pathOf = (path: ReadonlyArray<PropertyKey>): string =>
  path.reduce<string>(
    (named, key) => Predicate.isNumber(key) ? `${named}[]` : named === "" ? String(key) : `${named}.${String(key)}`,
    ""
  )

const undeclaredAt = (
  issue: SchemaIssue.Issue,
  at: ReadonlyArray<PropertyKey>
): Option.Option<ReadonlyArray<Undeclared>> =>
  Match.valueTags(issue, {
    UnexpectedKey: ({ input }) => Option.some([{ path: pathOf(at), input }]),
    Pointer: ({ issue: inner, path }) => undeclaredAt(inner, [...at, ...path]),
    Composite: ({ issues }) => Option.map(Option.all(issues.map((each) => undeclaredAt(each, at))), Arr.flatten),
    AnyOf: ({ issues }) => {
      const only = issues.flatMap((each) => Option.toArray(undeclaredAt(each, at)))

      return only.length === 1 ? Option.fromNullishOr(only[0]) : Option.none()
    },
    Filter: () => Option.none(),
    Encoding: () => Option.none(),
    InvalidType: () => Option.none(),
    InvalidValue: () => Option.none(),
    MissingKey: () => Option.none(),
    Forbidden: () => Option.none(),
    OneOf: () => Option.none()
  })

export const undeclared = (issue: SchemaIssue.Issue): Option.Option<ReadonlyArray<Undeclared>> =>
  undeclaredAt(issue, [])

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

const encoder = new TextEncoder()

export const Utf8Bytes = Schema.Uint8Array.pipe(
  Schema.decodeTo(
    Schema.String,
    new SchemaTransformation.Transformation(
      SchemaGetter.transformEffect((bytes: Uint8Array, options) =>
        Effect.try({
          try: () => utf8.decode(bytes),
          catch: () => new SchemaIssue.InvalidValue({ message: "not UTF-8" }, bytes, options)
        })
      ),
      SchemaGetter.transform((text: string) => encoder.encode(text))
    )
  )
)
