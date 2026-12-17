import { Time } from "@measuredintelligence/evals-core/schemas"
import { type Array as Arr, Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import * as Database from "../Api/Database.ts"
import * as Auth from "../Auth/Auth.ts"
import * as IdentityMirror from "../Identity/IdentityMirror.ts"

const CurrentSession = Schema.Struct({ user: IdentityMirror.User }).annotate({ identifier: "AuthCurrentSession" })

const SignOut = Schema.Struct({}).annotate({ identifier: "AuthSignOut" })

const SignedOut = Schema.Struct({ success: Schema.Boolean }).annotate({ identifier: "AuthSignedOut" })

export const CliToken = Schema.NonEmptyString.pipe(Schema.brand("CliToken")).annotate({ identifier: "CliToken" })

export type CliToken = typeof CliToken.Type

export const DeviceCode = Schema.NonEmptyString.pipe(Schema.brand("DeviceCode")).annotate({
  identifier: "DeviceCode"
})

export type DeviceCode = typeof DeviceCode.Type

export const UserCode = Schema.NonEmptyString.pipe(Schema.brand("UserCode")).annotate({ identifier: "UserCode" })

export type UserCode = typeof UserCode.Type

const DeviceCodeRequest = Schema.Struct({ client_id: Auth.ClientId }).annotate({
  identifier: "AuthDeviceCodeRequest"
})

const VerificationUri = Schema.String.check(Schema.makeFilter((uri) => URL.canParse(uri), { expected: "a URL" }))
  .pipe(Schema.brand("VerificationUri")).annotate({ identifier: "VerificationUri" })

export const DeviceSignIn = Schema.Struct({
  device_code: DeviceCode,
  user_code: UserCode,
  verification_uri: VerificationUri,
  verification_uri_complete: VerificationUri,
  expires_in: Time.Seconds,
  interval: Time.Seconds
}).annotate({ identifier: "AuthDeviceSignIn" })

export type DeviceSignIn = typeof DeviceSignIn.Type

export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"

const DeviceTokenRequest = Schema.Struct({
  grant_type: Schema.Literal(DEVICE_GRANT),
  device_code: DeviceCode,
  client_id: Auth.ClientId
}).annotate({ identifier: "AuthDeviceTokenRequest" })

export const DeviceToken = Schema.Struct({
  access_token: CliToken,
  token_type: Schema.Literal("Bearer"),
  expires_in: Time.Seconds
}).annotate({ identifier: "AuthDeviceToken" })

export type DeviceToken = typeof DeviceToken.Type

export const AuthorizationPending = Schema.Struct({
  error: Schema.Literal("authorization_pending"),
  error_description: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthAuthorizationPending" })

export type AuthorizationPending = typeof AuthorizationPending.Type

/**
 * Polled before its interval passed. RFC 8628 (section 3.5) has the client wait 5 s longer between polls from then
 * on; the interval `/device/token` enforces stays the same, so the client must keep the longer one itself.
 */
export const SlowDown = Schema.Struct({
  error: Schema.Literal("slow_down"),
  error_description: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthSlowDown" })

export type SlowDown = typeof SlowDown.Type

export const ExpiredToken = Schema.Struct({
  error: Schema.Literal("expired_token"),
  error_description: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthExpiredToken" })

export type ExpiredToken = typeof ExpiredToken.Type

export const AccessDenied = Schema.Struct({
  error: Schema.Literal("access_denied"),
  error_description: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthAccessDenied" })

export type AccessDenied = typeof AccessDenied.Type

export const InvalidGrant = Schema.Struct({
  error: Schema.Literal("invalid_grant"),
  error_description: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthInvalidGrant" })

export type InvalidGrant = typeof InvalidGrant.Type

export const InvalidClient = Schema.Struct({
  error: Schema.Literal("invalid_client"),
  error_description: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthInvalidClient" })

export type InvalidClient = typeof InvalidClient.Type

export const signOut = HttpApiEndpoint.post("signOut", "/sign-out", { payload: SignOut, success: SignedOut })
  .middleware(Database.Connection)

export const current = HttpApiEndpoint.get("current", "/get-session", { success: Schema.NullOr(CurrentSession) })
  .middleware(Database.Connection)
  .middleware(Auth.Credentialed)

export const deviceCode = HttpApiEndpoint.post("code", "/device/code", {
  payload: DeviceCodeRequest,
  success: DeviceSignIn,
  error: [InvalidClient, Auth.TooManyAttempts]
}).middleware(Database.Connection)

export const deviceToken = HttpApiEndpoint.post("token", "/device/token", {
  payload: DeviceTokenRequest,
  success: DeviceToken,
  error: [AuthorizationPending, SlowDown, ExpiredToken, AccessDenied, InvalidGrant, Auth.TooManyAttempts]
}).middleware(Database.Connection)

const cliSession = () => HttpApiGroup.make("session").add(signOut, current)

const cliDevice = () => HttpApiGroup.make("device").add(deviceCode, deviceToken)

class CliSession extends /* @__PURE__ */ cliSession() {}

class CliDevice extends /* @__PURE__ */ cliDevice() {}

export const auth = <const Groups extends Arr.NonEmptyReadonlyArray<HttpApiGroup.Constraint>>(...groups: Groups) =>
  HttpApi.make("auth").add(...groups).prefix("/api/auth")

export class CliApi extends /* @__PURE__ */ auth(CliSession, CliDevice) {}
