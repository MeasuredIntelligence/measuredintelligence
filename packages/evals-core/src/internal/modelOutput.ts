import { type Result, Schema } from "effect"

/* oxlint-disable ambral/no-json-codec-alias -- JSON embedded in another format: the text of a model's reply. */
export const decode = <A>(
  schema: Schema.ConstraintDecoder<A>
): (text: string) => Result.Result<A, Schema.SchemaError> => Schema.decodeResult(Schema.fromJsonString(schema))
/* oxlint-enable ambral/no-json-codec-alias */
