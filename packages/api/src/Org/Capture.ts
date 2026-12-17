import { Time, Wire } from "@measuredintelligence/evals-core/schemas"
import { Duration, Match, Option, Schema, Struct } from "effect"

export const Days = Schema.TaggedStruct("Days", {
  days: Time.Days.check(Schema.isBetween({ minimum: 1, maximum: 365 })).annotateKey({
    description: "How many days after its last turn a production trace is kept, from 1 to 365."
  })
}).annotate({ identifier: "CaptureRecordingDays" })

export const Recording = Schema.Union([Schema.Literal("forever"), Days, Schema.Literal("off")]).annotate({
  identifier: "CaptureRecording",
  description: "`forever`: production requests are recorded as traces and kept. `{ _tag: Days, days }`: they are " +
    "recorded, and each trace is deleted that many days after its last turn. `off`: they aren't recorded, and the " +
    "traces recorded before are deleted. A trace you add to a taskset is kept until you remove it, and an eval's " +
    "calls are recorded as their run's either way."
})

export type Recording = typeof Recording.Type

export const window = (recording: Recording): Option.Option<Time.Millis> =>
  recording === "forever"
    ? Option.none()
    : Option.some(Time.Millis.make(recording === "off" ? 0 : Duration.toMillis(Duration.days(recording.days))))

export const Inference = Schema.Literals(["any", "zero_retention"]).annotate({
  identifier: "CaptureInference",
  description: "`any`: calls go to any provider the org's routing sends the model to. `zero_retention`: only to " +
    "providers that keep nothing of a call; a model none of them serves is refused with `403 zdr_unavailable`."
})

export type Inference = typeof Inference.Type

export const Capture = Schema.Struct({ recording: Recording, inference: Inference }).annotate({
  identifier: "Capture"
})

export type Capture = typeof Capture.Type

export const Override = Capture.mapFields(Struct.map(Schema.optional)).annotate({ identifier: "CaptureOverride" })

export type Override = typeof Override.Type

export const Inherit = Schema.Literal("inherit")

/**
 * Optional keys, since `Schema.optional`'s JSON codec reads `null` as absent:
 * https://github.com/Effect-TS/effect/blob/effect%404.1.4/packages/effect/src/Schema.ts#L18237
 */
export const Change = Schema.Struct({
  recording: Schema.optionalKey(Schema.Union([Recording, Inherit])).annotateKey({
    description: "`forever`, `{ _tag: Days, days }` or `off`, or `inherit` to follow the org's again. Left out, it " +
      "stays as it was."
  }),
  inference: Schema.optionalKey(Schema.Union([Inference, Inherit])).annotateKey({
    description: "`any` or `zero_retention`, or `inherit` to follow the org's again. Left out, it stays as it was."
  })
}).annotate({ identifier: "SetWorkloadCapture" })

export type Change = typeof Change.Type

export const apply = (own: Override, change: Change): Override =>
  Wire.compact<Override>({
    recording: change.recording === undefined
      ? own.recording
      : change.recording === Inherit.literal
      ? undefined
      : change.recording,
    inference: change.inference === undefined
      ? own.inference
      : change.inference === Inherit.literal
      ? undefined
      : change.inference
  })

export const standard: Capture = { recording: "forever", inference: "any" }

export const strictest: Capture = { recording: "off", inference: "zero_retention" }

const kept = (recording: Recording): number => Option.getOrElse(window(recording), () => Infinity)

const stricter = (a: Recording, b: Option.Option<Recording>): Recording =>
  Option.match(b, { onNone: () => a, onSome: (other) => kept(other) < kept(a) ? other : a })

export const loosens = (before: Capture, after: Capture): boolean =>
  before.inference === "zero_retention" && after.inference === "any"

export const SetBy = Schema.Literals(["org", "workload"]).annotate({ identifier: "CaptureSetBy" })

export type SetBy = typeof SetBy.Type

export const inferenceSetBy = (org: Capture): SetBy => org.inference === "zero_retention" ? "org" : "workload"

export const effective = (org: Capture, override: Override): Capture => ({
  recording: stricter(org.recording, Option.fromUndefinedOr(override.recording)),
  inference: override.inference === "zero_retention" ? "zero_retention" : org.inference
})

export const tightens = (org: Capture, override: Override): boolean => {
  const applied = effective(org, override)

  return kept(applied.recording) < kept(org.recording) || applied.inference !== org.inference
}

export const DataHandling = Schema.TaggedUnion({
  Standard: {},
  ZdrShadowEvals: { days: Days.fields.days },
  ZdrNoShadowEvals: {}
}).annotate({
  identifier: "CaptureDataHandling",
  description: "`Standard`: calls go to any provider the org's routing sends the model to, and production requests " +
    "are recorded as traces and kept. `ZdrShadowEvals`: calls go only to providers that keep nothing of a call, " +
    "and each production trace is deleted `days` after its last turn. `ZdrNoShadowEvals`: calls go only to " +
    "providers that keep nothing of a call, production requests aren't recorded, and the traces recorded before are " +
    "deleted. A trace you add to a taskset is kept until you remove it."
})

export type DataHandling = typeof DataHandling.Type

export const of = (dataHandling: DataHandling): Capture =>
  Match.valueTags(dataHandling, {
    Standard: (): Capture => standard,
    ZdrShadowEvals: ({ days }): Capture => ({ recording: Days.make({ days }), inference: "zero_retention" }),
    ZdrNoShadowEvals: (): Capture => ({ recording: "off", inference: "zero_retention" })
  })

export const newOrg: DataHandling = DataHandling.cases.ZdrShadowEvals.make({ days: Time.Days.make(30) })

export const names: Record<DataHandling["_tag"], string> = {
  Standard: "Any inference + shadow evals",
  ZdrShadowEvals: "ZDR inference + shadow evals",
  ZdrNoShadowEvals: "ZDR inference + no shadow evals"
}
