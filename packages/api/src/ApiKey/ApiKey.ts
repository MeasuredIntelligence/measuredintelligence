import { Time } from "@measuredintelligence/evals-core/schemas"
import { Schema, Struct } from "effect"
import { ApiKeyId, UserId, UserName } from "../Ids.ts"
import * as Paging from "../Paging.ts"

export const Kind = Schema.Literals(["inference"]).annotate({ identifier: "ApiKeyKind" })

export type Kind = typeof Kind.Type

const prefixes: Record<Kind, string> = { inference: "ak" }

export const prefix = (kind: Kind, deployed: boolean): string => `${prefixes[kind]}_${deployed ? "live" : "test"}_`

export const KEY_LENGTH = 64

export const START_LENGTH = 4

const everyPrefix = Kind.literals.flatMap((kind) => [prefix(kind, true), prefix(kind, false)])

const generated = (length: number) => Schema.isPattern(new RegExp(`^(?:${everyPrefix.join("|")})[A-Za-z]{${length}}$`))

export const NAME_MAX_LENGTH = 32

export const Name = Schema.NonEmptyString.check(Schema.isMaxLength(NAME_MAX_LENGTH)).pipe(Schema.brand("ApiKeyName"))
  .annotate({ identifier: "ApiKeyName" })

export type Name = typeof Name.Type

export const CreateInput = Schema.Struct({
  name: Name,
  kind: Kind
}).annotate({ identifier: "CreateApiKey" })

export type CreateInput = typeof CreateInput.Type

export const Plaintext = Schema.String.check(generated(KEY_LENGTH)).pipe(Schema.brand("ApiKeyPlaintext")).annotate({
  identifier: "ApiKeyPlaintext"
})

export type Plaintext = typeof Plaintext.Type

export const Start = Schema.String.check(generated(START_LENGTH)).pipe(Schema.brand("ApiKeyStart")).annotate({
  identifier: "ApiKeyStart"
})

export type Start = typeof Start.Type

const Creator = Schema.Struct({
  id: UserId,
  name: Schema.optional(UserName)
}).annotate({ identifier: "ApiKeyCreator" })

export type Creator = typeof Creator.Type

export const Summary = Schema.Struct({
  id: ApiKeyId,
  kind: Kind,
  name: Name,
  start: Start,
  createdBy: Creator,
  enabled: Schema.Boolean,
  createdAt: Time.EpochMillis
}).annotate({ identifier: "ApiKey" })

export type Summary = typeof Summary.Type

export const Created = Schema.Struct({
  ...Struct.pick(Summary.fields, ["id", "kind", "name", "start"]),
  key: Plaintext
}).annotate({ identifier: "CreatedApiKey" })

export type Created = typeof Created.Type

export class NotFound extends Schema.TaggedError<NotFound>()("ApiKeyNotFound", {
  apiKey: ApiKeyId
}, { httpApiStatus: 404 }) {}

export const Page = Paging.page("ApiKeyPage", Summary, ApiKeyId)

export type Page = typeof Page.Type

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("ApiKeyCursorNotFound", {
  cursor: ApiKeyId
}, { httpApiStatus: 404 }) {}
