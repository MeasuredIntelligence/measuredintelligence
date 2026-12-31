import { HttpStatus, Time } from "@measuredintelligence/evals-core/schemas"
import { Data, Duration, Match, Option, Schema, SchemaTransformation, Struct } from "effect"
import * as ApiKey from "../ApiKey/ApiKey.ts"
import { CallId, ModelId, PublicId, WorkloadName } from "../Ids.ts"
import * as Paging from "../Paging.ts"
import { Outcome } from "../Trace/TraceRecording.ts"

export const DAYS_KEPT = Time.Days.make(30)

export const REQUEST_ID_HEADER = "x-request-id"

export const Id = Schema.String.check(Schema.isUUID(4)).annotate({
  identifier: "RequestFailureId",
  description: `A request's id, as its response's \`${REQUEST_ID_HEADER}\` header gave it.`
}).pipe(Schema.decodeTo(CallId, SchemaTransformation.toLowerCase()))

export const Reason = Schema.String.check(Schema.isPattern(/^[a-z][a-z_]{0,63}$/)).pipe(
  Schema.brand("RequestFailureReason")
).annotate({
  identifier: "RequestFailureReason",
  description: "Why the request failed, as Measured Intelligence sorts it. More reasons may be added."
})

export type Reason = typeof Reason.Type

export const Fault = Schema.Literals(["request", "measured", "provider"]).annotate({
  identifier: "RequestFailureFault",
  description: "Where the failure started: `request` (the request, its org's setup, or its client), `measured` " +
    "(Measured Intelligence), or `provider` (the model's provider)."
})

export type Fault = typeof Fault.Type

export const Explanation = Schema.Struct({
  fault: Fault,
  meaning: Schema.String.annotateKey({ description: "What went wrong, in one sentence." }),
  fix: Schema.String.annotateKey({ description: "What to do about it." })
}).annotate({ identifier: "RequestFailureExplanation" })

export type Explanation = typeof Explanation.Type

export const Endpoint = Schema.Literals(["chat_completions", "messages", "models"]).annotate({
  identifier: "RequestFailureEndpoint"
})

export type Endpoint = typeof Endpoint.Type

export const RequestedModel = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/)).pipe(
  Schema.brand("RequestFailureRequestedModel")
).annotate({ identifier: "RequestFailureRequestedModel" })

export type RequestedModel = typeof RequestedModel.Type

export const Attempts = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(
  Schema.brand("RequestFailureAttempts")
).annotate({ identifier: "RequestFailureAttempts" })

export type Attempts = typeof Attempts.Type

export const Key = Schema.Struct(Struct.pick(ApiKey.Summary.fields, ["id", "name", "start"])).annotate({
  identifier: "RequestFailureKey"
})

export type Key = typeof Key.Type

export const RequestFailure = Schema.Struct({
  id: Id.annotateKey({
    description: `The request's id, which its response's \`${REQUEST_ID_HEADER}\` header gave.`
  }),
  at: Time.EpochMillis.annotateKey({
    description: "When the request was received. In its trace, the failed call starts at this time."
  }),
  status: HttpStatus.Status.annotateKey({
    description: "The status the response started with. A stream that failed partway is a 200, and a request whose " +
      "disconnect was detected before a response is a 499. Early disconnects can go unobserved."
  }),
  reason: Reason,
  explanation: Explanation,
  endpoint: Endpoint,
  stream: Schema.Boolean,
  eval: Schema.Boolean.annotateKey({ description: "Whether an eval sent it." }),
  workload: Schema.optional(WorkloadName),
  requestedModel: Schema.optional(RequestedModel).annotateKey({
    description: "The model the request named. Absent when the request named none, or named something that doesn't " +
      "look like a model."
  }),
  model: Schema.optional(ModelId).annotateKey({ description: "The model the request was routed to." }),
  key: Schema.optional(Key),
  attempts: Attempts.annotateKey({
    description: "How many times the request was sent to a provider. 0 when it was refused before that."
  }),
  recording: Outcome,
  firstByteMs: Schema.optional(Time.Millis),
  durationMs: Time.Millis,
  trace: Schema.optional(PublicId).annotateKey({
    description: "The trace containing this request id. Absent until the call is saved, or when it was deleted."
  })
}).annotate({ identifier: "RequestFailure" })

export type RequestFailure = typeof RequestFailure.Type

export const Page = Paging.page("RequestFailurePage", RequestFailure, Id)

export type Page = typeof Page.Type

export const Group = Schema.Struct({
  reason: Reason,
  explanation: Explanation,
  count: Schema.Int,
  more: Schema.Boolean.annotateKey({
    description: "Whether there may have been more than `count`: past a limit, a reason's failures aren't kept."
  }),
  latest: Time.EpochMillis
}).annotate({ identifier: "RequestFailureGroup" })

export type Group = typeof Group.Type

export const Groups = Schema.Struct({ groups: Schema.Array(Group) }).annotate({ identifier: "RequestFailureGroups" })

export type Groups = typeof Groups.Type

const Evals = Schema.Literal("include").annotate({ identifier: "RequestFailureEvals" })

export const GroupsFilter = Schema.Struct({
  workload: Schema.optional(WorkloadName),
  since: Schema.optional(Time.EpochMillis).annotateKey({ description: "Only those received at or after it." }),
  evals: Schema.optional(Evals).annotateKey({
    description: "`include` lists the requests evals sent too, which are otherwise left out."
  })
}).annotate({ identifier: "RequestFailureGroupsFilter" })

export type GroupsFilter = typeof GroupsFilter.Type

export const Filter = Schema.Struct({
  ...GroupsFilter.fields,
  reason: Schema.optional(Reason),
  sort: Schema.optional(Paging.ByTime)
}).annotate({ identifier: "RequestFailureFilter" })

export type Filter = typeof Filter.Type

export class NotFound extends Schema.TaggedError<NotFound>()("RequestFailureNotFound", { id: Id }, {
  httpApiStatus: 404,
  description: "The caller's org has no failed request by this id: the request succeeded, failed over 30 days ago, " +
    "isn't logged yet, was missed during an outage or after a logging limit, or isn't one of this org's."
}) {}

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("RequestFailureCursorNotFound", {
  cursor: Id
}, { httpApiStatus: 404 }) {}

export type TraceLink = Data.TaggedEnum<{
  Saved: { readonly trace: PublicId }
  Pending: {}
  Gone: {}
  NotRecorded: { readonly recording: Exclude<Outcome, "recorded"> }
}>

export const TraceLink = Data.taggedEnum<TraceLink>()

const SAVED_WITHIN = Duration.toMillis(Duration.minutes(10))

export const traceLinkOf = (
  failure: Pick<RequestFailure, "at" | "durationMs" | "recording" | "trace">,
  now: Time.EpochMillis
): TraceLink => {
  if (failure.recording !== "recorded") return TraceLink.NotRecorded({ recording: failure.recording })

  return Option.match(Option.fromUndefinedOr(failure.trace), {
    onNone: () => now - (failure.at + failure.durationMs) < SAVED_WITHIN ? TraceLink.Pending() : TraceLink.Gone(),
    onSome: (trace) => TraceLink.Saved({ trace })
  })
}

const UNRECORDED = {
  untagged: "The request named no workload, so it wasn't recorded.",
  not_recorded: "Requests that call a model directly, without a workload, aren't recorded.",
  not_served: "The request got no response from a model, so there was nothing to record.",
  recordings_off: "Recording is off for this request's workload.",
  unsupported_tools: "The request used a kind of tool that can't be recorded."
} as const satisfies Record<Exclude<Outcome, "recorded">, string>

export const traceNoteOf = (link: TraceLink): Option.Option<string> =>
  Match.valueTags(link, {
    Saved: () => Option.none(),
    Pending: () => Option.some("The trace may still be saving or may have been deleted. Check again in a few minutes."),
    Gone: () => Option.some("The trace was deleted, or couldn't be saved."),
    NotRecorded: ({ recording }) => Option.some(UNRECORDED[recording])
  })
