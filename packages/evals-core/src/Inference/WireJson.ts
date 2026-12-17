import { type Option, type Result, Schema } from "effect"

/* oxlint-disable ambral/no-json-codec-alias -- Inference wire text (request bodies, SSE and EventStream payloads, whole response bodies) is decoded and encoded as raw text the HTTP schema helpers never see. */
export const decode = <A, I>(schema: Schema.Codec<A, I>): (text: string) => Result.Result<A, Schema.SchemaError> =>
  Schema.decodeResult(Schema.fromJsonString(schema))

export const decodeOption = <A, I>(schema: Schema.Codec<A, I>): (text: string) => Option.Option<A> =>
  Schema.decodeOption(Schema.fromJsonString(schema))

export const encode = <A, I>(schema: Schema.Codec<A, I>): (value: A) => string =>
  Schema.encodeSync(Schema.fromJsonString(schema))
/* oxlint-enable ambral/no-json-codec-alias */
