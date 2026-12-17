import { Schema } from "effect"

export const DecoratedFunctionConfig = Schema.Struct({
  fn: Schema.optionalKey(Schema.NullOr(Schema.String)),
  priority: Schema.optionalKey(Schema.NullOr(Schema.Int))
}).annotate({ identifier: "DecoratedFunctionConfig" })

export type DecoratedFunctionConfig = typeof DecoratedFunctionConfig.Type

export const RewardFunctionConfig = Schema.Struct({
  ...DecoratedFunctionConfig.fields,
  weight: Schema.optionalKey(Schema.NullOr(Schema.Finite))
}).annotate({ identifier: "RewardFunctionConfig" })

export type RewardFunctionConfig = typeof RewardFunctionConfig.Type
