import { Time } from "@measuredintelligence/evals-core/schemas"
import { Schema, SchemaTransformation } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import * as Auth from "../Auth/Auth.ts"
import * as OAuth from "../Auth/OAuth.ts"
import * as RequesterLocation from "../Auth/RequesterLocation.ts"
import * as IdentityMirror from "../Identity/IdentityMirror.ts"
import { ClientIp, Email, TypedEmail, UserName } from "../Ids.ts"
import { auth, current, deviceCode, deviceToken, ExpiredToken, signOut, UserCode } from "../internal/authEndpoints.ts"
import * as Invitations from "../Org/Invitations.ts"
import * as Database from "./Database.ts"

export {
  AccessDenied,
  AuthorizationPending,
  CliToken,
  DEVICE_GRANT,
  DeviceCode,
  DeviceSignIn,
  DeviceToken,
  ExpiredToken,
  InvalidClient,
  InvalidGrant,
  SlowDown,
  UserCode
} from "../internal/authEndpoints.ts"

export const PASSWORD_MIN_LENGTH = 10

export const PASSWORD_MAX_LENGTH = 128

export const Password = Schema.String.check(Schema.isMaxLength(PASSWORD_MAX_LENGTH)).pipe(Schema.brand("Password"))
  .annotate({ identifier: "Password" })

export type Password = typeof Password.Type

export const BotChallengeToken = Schema.NonEmptyString.check(Schema.isMaxLength(2048)).pipe(
  Schema.brand("BotChallengeToken")
).annotate({
  identifier: "BotChallengeToken"
})

export type BotChallengeToken = typeof BotChallengeToken.Type

export const BotChallengeSiteKey = Schema.NonEmptyString.pipe(Schema.brand("BotChallengeSiteKey")).annotate({
  identifier: "BotChallengeSiteKey"
})

export type BotChallengeSiteKey = typeof BotChallengeSiteKey.Type

export { SignalsToken } from "../Auth/Auth.ts"

export const AuthorizeUrl = Schema.String.check(Schema.makeFilter((uri) => URL.canParse(uri), { expected: "a URL" }))
  .pipe(Schema.brand("OAuthAuthorizeUrl")).annotate({ identifier: "OAuthAuthorizeUrl" })

export type AuthorizeUrl = typeof AuthorizeUrl.Type

export const OAuthStart = Schema.Struct({
  provider: OAuth.Provider,
  flow: OAuth.Flow,
  next: Schema.optional(OAuth.ReturnPath),
  invitationToken: Schema.optional(Invitations.Token),
  challengeToken: Schema.optional(BotChallengeToken),
  signalsToken: Schema.optional(Auth.SignalsToken)
}).annotate({ identifier: "AuthOAuthStart" })

export type OAuthStart = typeof OAuthStart.Type

export const OAuthStarted = Schema.Struct({
  url: AuthorizeUrl
}).annotate({ identifier: "AuthOAuthStarted" })

export type OAuthStarted = typeof OAuthStarted.Type

export const SignalsClientId = Schema.NonEmptyString.pipe(Schema.brand("SignalsClientId")).annotate({
  identifier: "SignalsClientId"
})

export type SignalsClientId = typeof SignalsClientId.Type

export const ClientConfig = Schema.Struct({
  challengeSiteKey: Schema.optional(BotChallengeSiteKey),
  signalsClientId: Schema.optional(SignalsClientId)
}).annotate({ identifier: "AuthClientConfig" })

export type ClientConfig = typeof ClientConfig.Type

export const SignUp = Schema.Struct({
  name: Schema.optional(UserName),
  email: TypedEmail,
  password: Password.check(Schema.isMinLength(PASSWORD_MIN_LENGTH)),
  invitationToken: Schema.optional(Invitations.Token),
  challengeToken: Schema.optional(BotChallengeToken),
  signalsToken: Schema.optional(Auth.SignalsToken)
}).annotate({ identifier: "AuthSignUp" })

export type SignUp = typeof SignUp.Type

export const SignIn = Schema.Struct({
  email: TypedEmail,
  password: Password,
  invitationToken: Schema.optional(Invitations.Token),
  challengeToken: Schema.optional(BotChallengeToken),
  signalsToken: Schema.optional(Auth.SignalsToken)
}).annotate({ identifier: "AuthSignIn" })

export type SignIn = typeof SignIn.Type

export const ResetToken = Schema.NonEmptyString.pipe(Schema.brand("ResetToken")).annotate({ identifier: "ResetToken" })

export type ResetToken = typeof ResetToken.Type

export const RequestPasswordReset = Schema.Struct({ email: TypedEmail }).annotate({
  identifier: "AuthRequestPasswordReset"
})

export type RequestPasswordReset = typeof RequestPasswordReset.Type

const PasswordResetRequested = Schema.Struct({ status: Schema.Boolean, message: Schema.String }).annotate({
  identifier: "AuthPasswordResetRequested"
})

export const resetRequested: typeof PasswordResetRequested.Type = {
  status: true,
  message: "If this email exists in our system, check your email for the reset link"
}

export const ResetPassword = Schema.Struct({
  token: ResetToken,
  newPassword: Password.check(Schema.isMinLength(PASSWORD_MIN_LENGTH))
}).annotate({ identifier: "AuthResetPassword" })

export type ResetPassword = typeof ResetPassword.Type

const Done = Schema.Struct({ status: Schema.Boolean }).annotate({ identifier: "AuthDone" })

export const VerificationCode = Schema.String.check(Schema.isPattern(/^\d{6}$/)).pipe(
  Schema.brand("VerificationCode")
).annotate({ identifier: "VerificationCode" })

export type VerificationCode = typeof VerificationCode.Type

const VerifyEmail = Schema.Struct({ code: VerificationCode }).annotate({ identifier: "AuthVerifyEmail" })

const SendVerificationEmail = Schema.Struct({}).annotate({ identifier: "AuthSendVerificationEmail" })

const Authenticated = Schema.Struct({ user: IdentityMirror.User }).annotate({ identifier: "AuthAuthenticated" })

export const Rename = Schema.Struct({
  firstName: UserName.check(Schema.isTrimmed(), Schema.isNonEmpty()),
  lastName: Schema.optional(UserName.check(Schema.isTrimmed()))
}).annotate({ identifier: "AuthRename" })

export type Rename = typeof Rename.Type

export const EmailTaken = Schema.Struct({
  code: Schema.Literal("USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"),
  message: Schema.String
}).pipe(HttpApiSchema.status(422)).annotate({ identifier: "AuthEmailTaken" })

export type EmailTaken = typeof EmailTaken.Type

export const PasswordAdvice = Schema.String.pipe(Schema.brand("PasswordAdvice")).annotate({
  identifier: "PasswordAdvice"
})

export type PasswordAdvice = typeof PasswordAdvice.Type

export const PasswordProblem = Schema.TaggedUnion({
  TooShort: { minimumLength: Schema.Int },
  TooWeak: { warning: Schema.optional(PasswordAdvice), suggestions: Schema.Array(PasswordAdvice) },
  Other: { message: Schema.String }
}).annotate({ identifier: "PasswordProblem" })

export type PasswordProblem = typeof PasswordProblem.Type

export const PasswordRejected = Schema.Struct({
  code: Schema.Literal("PASSWORD_REJECTED"),
  message: Schema.String,
  problems: Schema.Array(PasswordProblem)
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthPasswordRejected" })

export type PasswordRejected = typeof PasswordRejected.Type

export const InvalidToken = Schema.Struct({
  code: Schema.Literal("INVALID_TOKEN"),
  message: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthInvalidToken" })

export type InvalidToken = typeof InvalidToken.Type

export const VerificationRequired = Schema.Struct({
  code: Schema.Literal("EMAIL_VERIFICATION_REQUIRED"),
  message: Schema.String,
  email: Email
}).pipe(HttpApiSchema.status(403)).annotate({ identifier: "AuthVerificationRequired" })

export type VerificationRequired = typeof VerificationRequired.Type

export const CodeInvalid = Schema.Struct({
  code: Schema.Literal("INVALID_CODE"),
  message: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthCodeInvalid" })

export type CodeInvalid = typeof CodeInvalid.Type

export const VerificationExpired = Schema.Struct({
  code: Schema.Literal("VERIFICATION_EXPIRED"),
  message: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthVerificationExpired" })

export type VerificationExpired = typeof VerificationExpired.Type

export const WrongCredentials = Schema.Struct({
  code: Schema.Literal("INVALID_EMAIL_OR_PASSWORD"),
  message: Schema.String
}).pipe(HttpApiSchema.status(401)).annotate({ identifier: "AuthWrongCredentials" })

export type WrongCredentials = typeof WrongCredentials.Type

export const ChallengeFailed = Schema.Struct({
  code: Schema.Literal("CHALLENGE_FAILED"),
  message: Schema.String
}).pipe(HttpApiSchema.status(403)).annotate({ identifier: "AuthChallengeFailed" })

export type ChallengeFailed = typeof ChallengeFailed.Type

export const Blocked = Schema.Struct({
  code: Schema.Literal("BLOCKED"),
  message: Schema.String
}).pipe(HttpApiSchema.status(403)).annotate({ identifier: "AuthBlocked" })

export type Blocked = typeof Blocked.Type

export const UserCodeFromInput = Schema.String.pipe(Schema.decodeTo(
  UserCode,
  SchemaTransformation.transform({
    decode: (input) => input.replace(/[^a-zA-Z0-9]/g, "").toUpperCase(),
    encode: (code) => code
  })
))

export const DeviceStatus = Schema.Literals(["pending", "approved", "denied"]).annotate({ identifier: "DeviceStatus" })

export type DeviceStatus = typeof DeviceStatus.Type

export type DeviceDecision = Exclude<DeviceStatus, "pending">

export const DeviceRequest = Schema.Struct({
  requestedAt: Time.EpochMillis,
  ip: Schema.optional(ClientIp),
  location: Schema.optional(RequesterLocation.Location)
}).annotate({ identifier: "AuthDeviceRequest" })

export type DeviceRequest = typeof DeviceRequest.Type

export const DeviceVerification = Schema.Struct({
  user_code: UserCode,
  status: DeviceStatus,
  ...DeviceRequest.fields
}).annotate({ identifier: "AuthDeviceVerification" })

export type DeviceVerification = typeof DeviceVerification.Type

const DeviceDecisionRequest = Schema.Struct({ userCode: UserCode }).annotate({ identifier: "AuthDeviceDecision" })

const Decided = Schema.Struct({ success: Schema.Boolean }).annotate({ identifier: "AuthDeviceDecided" })

export const InvalidRequest = Schema.Struct({
  error: Schema.Literal("invalid_request"),
  error_description: Schema.String
}).pipe(HttpApiSchema.status(400)).annotate({ identifier: "AuthInvalidRequest" })

export type InvalidRequest = typeof InvalidRequest.Type

const session = () =>
  HttpApiGroup.make("session")
    .add(
      HttpApiEndpoint.get("config", "/config", { success: ClientConfig }),
      HttpApiEndpoint.post("signUp", "/sign-up/email", {
        payload: SignUp,
        success: Authenticated,
        error: [EmailTaken, PasswordRejected, VerificationRequired, ChallengeFailed, Blocked, Auth.TooManyAttempts]
      }).middleware(Database.Connection),
      HttpApiEndpoint.post("signIn", "/sign-in/email", {
        payload: SignIn,
        success: Authenticated,
        error: [WrongCredentials, VerificationRequired, ChallengeFailed, Blocked, Auth.TooManyAttempts]
      }).middleware(Database.Connection),
      HttpApiEndpoint.post("startOAuth", "/oauth/start", {
        payload: OAuthStart,
        success: OAuthStarted,
        error: [ChallengeFailed, Auth.TooManyAttempts]
      }),
      HttpApiEndpoint.get("oauthCallback", "/oauth/callback", {
        query: {
          code: Schema.optional(Schema.String),
          state: Schema.optional(Schema.String),
          error: Schema.optional(Schema.String),
          error_description: Schema.optional(Schema.String)
        },
        success: HttpApiSchema.Empty(302)
      }).middleware(Database.Connection),
      HttpApiEndpoint.post("verifyEmail", "/verify-email", {
        payload: VerifyEmail,
        success: Authenticated,
        error: [CodeInvalid, VerificationExpired, Blocked, Auth.TooManyAttempts]
      }).middleware(Database.Connection),
      HttpApiEndpoint.post("sendVerificationEmail", "/send-verification-email", {
        payload: SendVerificationEmail,
        success: Done,
        error: [VerificationExpired, Auth.TooManyAttempts]
      }).middleware(Database.Connection),
      signOut,
      current,
      HttpApiEndpoint.post("rename", "/update-user", {
        payload: Rename,
        success: Authenticated
      }).middleware(Database.Connection).middleware(Auth.BrowserSession),
      HttpApiEndpoint.post("requestPasswordReset", "/request-password-reset", {
        payload: RequestPasswordReset,
        success: PasswordResetRequested,
        error: Auth.TooManyAttempts
      }).middleware(Database.Connection),
      HttpApiEndpoint.post("resetPassword", "/reset-password", {
        payload: ResetPassword,
        success: Done,
        error: [InvalidToken, PasswordRejected, Auth.TooManyAttempts]
      }).middleware(Database.Connection)
    )

const device = () =>
  HttpApiGroup.make("device").add(
    deviceCode,
    deviceToken,
    HttpApiEndpoint.get("verify", "/device", {
      query: { user_code: UserCode },
      success: DeviceVerification,
      error: [InvalidRequest, ExpiredToken]
    }).middleware(Database.Connection).middleware(Auth.BrowserSession),
    HttpApiEndpoint.post("approve", "/device/approve", {
      payload: DeviceDecisionRequest,
      success: Decided,
      error: [InvalidRequest, ExpiredToken]
    }).middleware(Database.Connection).middleware(Auth.BrowserSession),
    HttpApiEndpoint.post("deny", "/device/deny", {
      payload: DeviceDecisionRequest,
      success: Decided,
      error: [InvalidRequest, ExpiredToken]
    }).middleware(Database.Connection).middleware(Auth.BrowserSession)
  )

class Session extends /* @__PURE__ */ session() {}

class Device extends /* @__PURE__ */ device() {}

export class Api extends /* @__PURE__ */ auth(Session, Device) {}
