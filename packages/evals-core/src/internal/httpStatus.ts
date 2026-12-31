import { Schema } from "effect"

export const Status = Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })).annotate({
  identifier: "HttpStatus"
})

export type Status = typeof Status.Type
