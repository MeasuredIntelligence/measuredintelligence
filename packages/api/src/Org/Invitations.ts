import { Time } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { Email, InvitationId, OrgId, TypedEmail, UserId, UserName } from "../Ids.ts"
import * as OrgAccess from "./OrgAccess.ts"

export const Token = Schema.NonEmptyString.pipe(Schema.brand("InvitationToken")).annotate({
  identifier: "InvitationToken"
})

export type Token = typeof Token.Type

/** The most WorkOS allows: `expires_in_days`, 1–30 (https://workos.com/docs/reference/authkit/invitation/send). */
export const LIFETIME = Time.Days.make(30)

export const State = Schema.Literals(["pending", "accepted", "expired", "revoked"]).annotate({
  identifier: "InvitationState"
})

export type State = typeof State.Type

export const Invitation = Schema.Struct({
  id: InvitationId,
  email: Email,
  role: OrgAccess.Role,
  state: State,
  expiresAt: Time.EpochMillis,
  inviter: Schema.optional(UserId),
  token: Schema.optional(Token)
}).annotate({ identifier: "Invitation" })

export type Invitation = typeof Invitation.Type

export const Pending = Schema.Struct({ invitation: Invitation, org: OrgId }).annotate({
  identifier: "PendingInvitation"
})

export type Pending = typeof Pending.Type

export const Invite = Schema.Struct({ email: TypedEmail, role: OrgAccess.Assignable }).annotate({
  identifier: "InviteMember"
})

export type Invite = typeof Invite.Type

export const Link = Schema.Struct({ token: Token }).annotate({ identifier: "InvitationLink" })

export type Link = typeof Link.Type

const Status = Schema.Literals(["open", "ended"]).annotate({ identifier: "InvitationStatus" })

export const Preview = Schema.Struct({
  email: Email,
  org: Schema.Struct({ name: OrgAccess.Name, slug: OrgAccess.Slug }),
  inviter: Schema.optional(Schema.Struct({ name: UserName })),
  expiresAt: Time.EpochMillis,
  status: Status
}).annotate({ identifier: "InvitationPreview" })

export type Preview = typeof Preview.Type

export class NotFound extends Schema.TaggedError<NotFound>()("InvitationNotFound", {}, { httpApiStatus: 404 }) {}

export class AlreadyMember extends Schema.TaggedError<AlreadyMember>()("InviteeAlreadyMember", {}, {
  httpApiStatus: 409
}) {}

export class AlreadyInvited extends Schema.TaggedError<AlreadyInvited>()("InviteeAlreadyInvited", {}, {
  httpApiStatus: 409
}) {}

export class WrongAccount extends Schema.TaggedError<WrongAccount>()("InvitationForAnotherAccount", {}, {
  httpApiStatus: 403
}) {}

export const status = (
  invitation: Pick<Invitation, "state" | "expiresAt">,
  now: Time.EpochMillis
): typeof Status.Type => invitation.state === "pending" && invitation.expiresAt > now ? "open" : "ended"
