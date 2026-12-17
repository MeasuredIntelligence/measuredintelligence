import { Schema } from "effect"
import { Email, UserId, UserName } from "../Ids.ts"

export const User = Schema.Struct({
  id: UserId,
  email: Email,
  name: UserName
}).annotate({ identifier: "IdentityUser" })

export type User = typeof User.Type
