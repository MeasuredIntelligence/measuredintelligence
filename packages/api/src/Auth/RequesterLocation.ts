import { Schema } from "effect"

export const City = Schema.NonEmptyString.pipe(Schema.brand("City")).annotate({ identifier: "City" })

export type City = typeof City.Type

export const Country = Schema.NonEmptyString.pipe(Schema.brand("Country")).annotate({ identifier: "Country" })

export type Country = typeof Country.Type

export const Location = Schema.Struct({
  city: Schema.optional(City),
  country: Schema.optional(Country)
}).annotate({ identifier: "RequesterLocation" })

export type Location = typeof Location.Type
