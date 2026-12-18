import { Schema } from "effect"
import { OrgId } from "../Ids.ts"
import * as Paging from "../Paging.ts"

export const Slug = Schema.NonEmptyString.pipe(Schema.brand("OrgSlug")).annotate({ identifier: "OrgSlug" })

export type Slug = typeof Slug.Type

export const Name = Schema.NonEmptyString.pipe(Schema.brand("OrgName")).annotate({ identifier: "OrgName" })

export type Name = typeof Name.Type

const IDEMPOTENCY_KEY_MAX_LENGTH = 128

export const IdempotencyKey = Schema.NonEmptyString.check(
  Schema.isMaxLength(IDEMPOTENCY_KEY_MAX_LENGTH),
  Schema.isPattern(/^[!-~]+$/)
).pipe(
  Schema.brand("OrgCreateIdempotencyKey")
).annotate({ identifier: "OrgCreateIdempotencyKey" })

export type IdempotencyKey = typeof IdempotencyKey.Type

export const State = Schema.Literals(["active", "suspended"]).annotate({ identifier: "OrgAccessState" })

export type State = typeof State.Type

export class NotFound extends Schema.TaggedError<NotFound>()("OrgNotFound", {
  org: OrgId
}, { httpApiStatus: 404 }) {}

export const Role = Schema.Literals(["owner", "admin", "member"]).annotate({ identifier: "OrgRole" })

export type Role = typeof Role.Type

export const Assignable = Role.pick(["admin", "member"]).annotate({ identifier: "OrgAssignableRole" })

export type Assignable = typeof Assignable.Type

export const Membership = Schema.Struct({
  org: OrgId,
  name: Name,
  slug: Slug,
  state: State,
  role: Role
}).annotate({ identifier: "OrgMembership" })

export type Membership = typeof Membership.Type

export const Page = Paging.page("OrgMembershipPage", Membership, OrgId)

export type Page = typeof Page.Type

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("OrgCursorNotFound", {
  cursor: OrgId
}, { httpApiStatus: 404 }) {}
