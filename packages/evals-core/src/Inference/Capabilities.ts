import { Schema } from "effect"

export const SamplingKey = Schema.NonEmptyString.pipe(Schema.brand("SamplingKey")).annotate({
  identifier: "SamplingKey"
})

export type SamplingKey = typeof SamplingKey.Type

export const CapabilityName = Schema.String.pipe(Schema.brand("CapabilityName")).annotate({
  identifier: "SettingsCapabilityName"
})

export type CapabilityName = typeof CapabilityName.Type
