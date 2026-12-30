import { Clock, DateTime, Duration, Effect, Option, Schema, SchemaTransformation } from "effect"

export const EpochMillis = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("EpochMillis"))
  .annotate({ identifier: "EpochMillis" })

export type EpochMillis = typeof EpochMillis.Type

export const EpochSeconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("EpochSeconds"))
  .annotate({ identifier: "EpochSeconds" })

export type EpochSeconds = typeof EpochSeconds.Type

export const FromIso = Schema.DateFromString.pipe(
  Schema.decodeTo(EpochMillis, SchemaTransformation.dateFromMillis.flip())
)

export const FromUtcString = Schema.Trim.pipe(
  Schema.decodeTo(Schema.DateTimeUtcFromString),
  Schema.decodeTo(Schema.flip(Schema.DateTimeUtcFromMillis)),
  Schema.decodeTo(EpochMillis)
)

export const EpochMillisFromNanos = Schema.BigInt.check(Schema.isGreaterThanOrEqualToBigInt(1_000_000n)).pipe(
  Schema.decodeTo(
    EpochMillis,
    SchemaTransformation.transform({
      decode: (ns) => Number(ns / 1_000_000n),
      encode: (ms) => BigInt(ms) * 1_000_000n
    })
  )
)

export const Seconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("Seconds"))
  .annotate({ identifier: "Seconds", description: "A duration, in whole seconds" })

export type Seconds = typeof Seconds.Type

export const Days = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("Days"))
  .annotate({ identifier: "Days", description: "A duration, in whole days" })

export type Days = typeof Days.Type

export const Millis = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("Millis"))
  .annotate({ identifier: "Millis", description: "A duration, in milliseconds" })

export type Millis = typeof Millis.Type

export const MillisFromSeconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).pipe(
  Schema.decodeTo(
    Millis,
    SchemaTransformation.transform({
      decode: (seconds) => Duration.toMillis(Duration.seconds(seconds)),
      encode: (ms) => Duration.toSeconds(Duration.millis(ms))
    })
  )
)

export const Zone = Schema.String.check(
  Schema.makeFilter((zone) =>
    (/^[A-Za-z]/.test(zone) && Option.isSome(DateTime.zoneMakeNamed(zone))) ||
    "an IANA time zone the runtime knows, such as `America/New_York`, not an offset"
  )
).pipe(
  Schema.decodeTo(
    Schema.String.pipe(Schema.brand("TimeZone")),
    SchemaTransformation.transform({
      decode: (zone) => DateTime.zoneToString(DateTime.zoneMakeNamedUnsafe(zone)),
      encode: (zone) => zone
    })
  )
).annotate({ identifier: "TimeZone" })

export type Zone = typeof Zone.Type

export const UTC = Zone.make("UTC")

export const now: Effect.Effect<EpochMillis> = Effect.map(
  Clock.currentTimeMillis,
  (ms) => EpochMillis.make(Math.floor(ms))
)

export const toDateTime = (instant: EpochMillis): DateTime.Utc => DateTime.makeUnsafe(instant)
