import { Tokens as EvalsTokens } from "@measuredintelligence/evals-core/schemas"
import { BigDecimal, Schema, SchemaGetter, SchemaTransformation, Struct } from "effect"

/**
 * `amount` as a plain decimal, never in exponent notation, which `BigDecimal.format` writes one of 16 or more decimal
 * places in (effect@4.1.4's `BigDecimal.format`): OpenRouter lists Gemini Flash's cache writes to 22 places, so their
 * price per million would read `4.16666666666667e-2`, like a float, where it is the exact `0.0416666666666667`.
 */
export const plainDecimal = (amount: BigDecimal.BigDecimal): string => {
  const { scale, value } = BigDecimal.normalize(amount)

  if (scale <= 0) return `${value}${"0".repeat(-scale)}`
  const padded = `${value}`.padStart(scale + 1, "0")

  return `${padded.slice(0, -scale)}.${padded.slice(-scale)}`
}

export const Usd = Schema.String.pipe(
  Schema.decodeTo(
    Schema.BigDecimal,
    new SchemaTransformation.Transformation(
      SchemaTransformation.bigDecimalFromString.decode,
      SchemaGetter.transform(plainDecimal)
    )
  )
).check(Schema.isGreaterThanOrEqualToBigDecimal(BigDecimal.fromBigInt(0n))).pipe(Schema.brand("Usd")).annotate({
  identifier: "Usd"
})

export type Usd = typeof Usd.Type

export const ShownCostUsd = EvalsTokens.ShownCostUsd

export type ShownCostUsd = EvalsTokens.ShownCostUsd

export const TokenCount = EvalsTokens.TokenCount

export type TokenCount = EvalsTokens.TokenCount

export const Tokens = EvalsTokens.Tokens

export type Tokens = EvalsTokens.Tokens

export const Rates = Schema.Struct({
  inputPerMTok: Usd,
  outputPerMTok: Usd,
  cacheReadPerMTok: Schema.optional(Usd),
  cacheWritePerMTok: Schema.optional(Usd),
  cacheWriteHourPerMTok: Schema.optional(Usd)
}).annotate({ identifier: "PriceRates" })

export type Rates = typeof Rates.Type

export const ThresholdBorrowed = Schema.Boolean.pipe(Schema.brand("PriceThresholdBorrowed")).annotate({
  identifier: "PriceThresholdBorrowed"
})

export type ThresholdBorrowed = typeof ThresholdBorrowed.Type

export const Tier = Rates.mapFields(Struct.assign({
  minPromptTokens: TokenCount,
  thresholdBorrowed: Schema.optional(ThresholdBorrowed)
})).annotate({ identifier: "PriceTier" })

export type Tier = typeof Tier.Type

export const Price = Rates.mapFields(Struct.assign({ tiers: Schema.optional(Schema.NonEmptyArray(Tier)) })).annotate({
  identifier: "Price"
})

export type Price = typeof Price.Type

export const merged = (base: Rates, tier: Rates): Rates => ({
  inputPerMTok: tier.inputPerMTok,
  outputPerMTok: tier.outputPerMTok,
  cacheReadPerMTok: tier.cacheReadPerMTok ?? base.cacheReadPerMTok,
  cacheWritePerMTok: tier.cacheWritePerMTok ?? base.cacheWritePerMTok,
  cacheWriteHourPerMTok: tier.cacheWriteHourPerMTok ?? base.cacheWriteHourPerMTok
})
