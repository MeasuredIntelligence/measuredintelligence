import { Context, Option, Result, Schema } from "effect"
import type { HttpMethod } from "effect/http"
import { HttpApiMiddleware, HttpApiSecurity, OpenApi } from "effect/http-api"
import type { SqlClient } from "effect/sql"
import { Unauthorized, Unavailable } from "../Errors.ts"
import type { OrgId, UserId } from "../Ids.ts"
import * as OrgAccess from "../Org/OrgAccess.ts"

export type Caller = {
  readonly org: OrgId
  readonly role: OrgAccess.Role
  readonly user: UserId
}

export const callerOf = (
  org: OrgId,
  user: UserId,
  membership: Option.Option<OrgAccess.Membership>
): Result.Result<Caller, Unauthorized | OrgNotEnabled> => {
  if (Option.isNone(membership)) return Result.fail(new Unauthorized())
  const { role, state } = membership.value

  if (state !== "active") return Result.fail(new OrgNotEnabled({ state }))

  return Result.succeed({ org, role, user })
}

export { TooManyAttempts, Unauthorized, Unavailable } from "../Errors.ts"

export class CurrentCaller
  extends Context.Service<CurrentCaller, Caller>()("@measuredintelligence/api/Auth/CurrentCaller")
{}

export const Via = Schema.Literals(["browser", "cli"]).annotate({ identifier: "SignedInVia" })

export type Via = typeof Via.Type

export class CurrentUser extends Context.Service<CurrentUser, { readonly user: UserId; readonly via: Via }>()(
  "@measuredintelligence/api/Auth/CurrentUser"
) {}

export class OrgNotEnabled extends Schema.TaggedError<OrgNotEnabled>()("OrgNotEnabled", {
  state: OrgAccess.State.pick(["suspended"])
}, { httpApiStatus: 403 }) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {
  required: Schema.Array(OrgAccess.Role)
}, { httpApiStatus: 403 }) {}

const SessionCookie = HttpApiSecurity.apiKey({ in: "cookie", key: "__Host-measured.session" }).pipe(
  HttpApiSecurity.annotate(
    OpenApi.Description,
    "The session cookie set by `POST /api/auth/sign-in/email`, `/api/auth/sign-up/email` and `/api/auth/verify-email`."
  )
)

const SessionBearer = HttpApiSecurity.bearer.pipe(
  HttpApiSecurity.annotate(OpenApi.Description, "A CLI token, as `POST /api/auth/device/token` answers it.")
)

export const ClientId = Schema.NonEmptyString.pipe(Schema.brand("ClientId")).annotate({ identifier: "ClientId" })

export type ClientId = typeof ClientId.Type

export const CLIENT_ID = ClientId.make("measured-cli")

export const SignalsToken = Schema.NonEmptyString.pipe(Schema.brand("SignalsToken")).annotate({
  identifier: "SignalsToken"
})

export type SignalsToken = typeof SignalsToken.Type

/** @effect-expect-leaking HttpServerRequest | ParsedSearchParams | RouteContext */
export class SignedIn extends HttpApiMiddleware.Service<SignedIn, { provides: CurrentUser }>()(
  "@measuredintelligence/api/Auth/SignedIn",
  {
    requiredForClient: true,
    security: { bearer: SessionBearer, session: SessionCookie },
    error: [Unauthorized, Unavailable]
  }
) {}

export class BrowserSession extends HttpApiMiddleware.Service<BrowserSession, { provides: CurrentUser }>()(
  "@measuredintelligence/api/Auth/BrowserSession",
  { security: { session: SessionCookie }, error: [Unauthorized, Unavailable] }
) {}

export class Credentialed
  extends HttpApiMiddleware.Service<Credentialed>()("@measuredintelligence/api/Auth/Credentialed")
{}

export const layerClient = HttpApiMiddleware.layerClient(SignedIn, ({ next, request }) => next(request))

export class Membership extends HttpApiMiddleware.Service<
  Membership,
  { requires: CurrentUser | SqlClient.SqlClient; provides: CurrentCaller }
>()(
  "@measuredintelligence/api/Auth/Membership",
  { error: [Unauthorized, Unavailable, OrgNotEnabled] }
) {}

export class Authorization extends HttpApiMiddleware.Service<Authorization, { requires: CurrentCaller }>()(
  "@measuredintelligence/api/Auth/Authorization",
  { error: Forbidden }
) {}

export class Managers extends HttpApiMiddleware.Service<Managers, { requires: CurrentCaller }>()(
  "@measuredintelligence/api/Auth/Managers",
  { error: Forbidden }
) {}

const managers: ReadonlyArray<OrgAccess.Role> = ["owner", "admin"]

export const forbiddenToManage = (role: OrgAccess.Role): Option.Option<Forbidden> =>
  managers.includes(role) ? Option.none() : Option.some(new Forbidden({ required: managers }))

export const authorize = (method: HttpMethod.HttpMethod, role: OrgAccess.Role): Option.Option<Forbidden> =>
  method === "GET" ? Option.none() : forbiddenToManage(role)

export const canManage = (role: OrgAccess.Role): boolean => Option.isNone(forbiddenToManage(role))

const relativeUrlBase = "http://relative.invalid"

const relativeUrlOrigin = new URL(relativeUrlBase).origin

const parseRelativeUrl = (path: string): Option.Option<URL> =>
  URL.canParse(path, relativeUrlBase) ? Option.some(new URL(path, relativeUrlBase)) : Option.none()

const hasControlCharacter = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)

    if (code < 0x20 || code === 0x7f) return true
  }

  return false
}

const isRelativeSameOriginPath = (path: string): boolean =>
  path.startsWith("/") &&
  !hasControlCharacter(path) &&
  Option.exists(parseRelativeUrl(path), (parsed) => parsed.origin === relativeUrlOrigin)

export const safeNext = (raw: Option.Option<string>): string =>
  Option.getOrElse(Option.filter(raw, isRelativeSameOriginPath), () => "/")

export const onboardingNext = (raw: Option.Option<string>): Option.Option<string> =>
  Option.filter(
    Option.some(safeNext(raw)),
    (path) => Option.exists(parseRelativeUrl(path), (parsed) => parsed.pathname === "/device")
  )
