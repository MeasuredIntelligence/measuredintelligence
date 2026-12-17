import { Option, Schema } from "effect"
import { ScorerName } from "../Ids.ts"
import { Sampling } from "./Sampling.ts"

const Seconds = Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0)))

const ClientTimeoutConfig = Schema.Struct({
  connect: Schema.optionalKey(Seconds),
  read: Schema.optionalKey(Seconds),
  write: Schema.optionalKey(Seconds),
  pool: Schema.optionalKey(Seconds)
}).annotate({ identifier: "ClientTimeoutConfig" })

export const JudgeConfig = Schema.StructWithRest(
  Schema.Struct({
    base_url: Schema.optionalKey(Schema.String),
    api_key_var: Schema.optionalKey(Schema.String),
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    headers_from_env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    timeout: Schema.optionalKey(ClientTimeoutConfig),
    id: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    weight: Schema.optionalKey(Schema.Finite),
    model: Schema.optionalKey(Schema.String),
    sampling: Schema.optionalKey(Sampling),
    prompt: Schema.optionalKey(Schema.NullOr(Schema.String))
  }),
  [Schema.Record(Schema.String, Schema.Json)]
).annotate({ identifier: "JudgeConfig" })

export type JudgeConfig = typeof JudgeConfig.Type

export const key = (config: JudgeConfig): Option.Option<ScorerName> => {
  const name = config.name || config.id

  return name ? Option.some(ScorerName.make(name)) : Option.none()
}
