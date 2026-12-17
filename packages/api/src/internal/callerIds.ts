import { Schema } from "effect"

export const ORG_ID_MAX_LENGTH = 128

export const OrgId = Schema.NonEmptyString.check(Schema.isPattern(/^[^:]+$/), Schema.isMaxLength(ORG_ID_MAX_LENGTH))
  .pipe(Schema.brand("OrgId")).annotate({ identifier: "OrgId" })

export type OrgId = typeof OrgId.Type

export const ApiKeyId = Schema.NonEmptyString.pipe(Schema.brand("ApiKeyId")).annotate({ identifier: "ApiKeyId" })

export type ApiKeyId = typeof ApiKeyId.Type
