import { Schema } from "effect"

export const Provider = Schema.Literals(["google"]).annotate({ identifier: "OAuthProvider" })

export type Provider = typeof Provider.Type

export const Flow = Schema.Literals(["sign-in", "sign-up", "invite"]).annotate({ identifier: "OAuthFlow" })

export type Flow = typeof Flow.Type

export const Error = Schema.Literals(["cancelled", "expired", "blocked", "wrong_account", "failed"]).annotate({
  identifier: "OAuthError"
})

export type Error = typeof Error.Type

export const ReturnPath = Schema.NonEmptyString.pipe(Schema.brand("OAuthReturnPath")).annotate({
  identifier: "OAuthReturnPath"
})

export type ReturnPath = typeof ReturnPath.Type
