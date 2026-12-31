import { Message, MessageNode, ModelCall, ReplayTurn, Time, Tool } from "@measuredintelligence/evals-core/schemas"
import { Array as Arr, Data, Option, Schema, SchemaTransformation } from "effect"
import * as Pricing from "../Billing/Pricing.ts"
import { CallId, EndUserId, NodeId, ScenarioId, SessionId, TasksetId, TasksetName, WorkloadName } from "../Ids.ts"
import * as Labels from "../Label/Labels.ts"
import * as Paging from "../Paging.ts"
import * as AmbralInfo from "./AmbralInfo.ts"
import * as TraceRecording from "./TraceRecording.ts"

export const Ref = Schema.String.check(Schema.isPattern(/^tr_[0-9a-f]{16}(:[0-9]+)?$/)).pipe(
  Schema.decodeTo(
    Schema.Struct({ trace: TraceRecording.PublicId, leaf: Schema.optional(NodeId) }),
    SchemaTransformation.transform<{ readonly trace: string; readonly leaf?: number | undefined }, string>({
      decode: (text) => {
        const [trace = "", leaf] = text.split(":")

        return { trace, leaf: leaf === undefined ? undefined : Number(leaf) }
      },
      encode: ({ trace, leaf }) => leaf === undefined ? trace : `${trace}:${leaf}`
    })
  )
).annotate({ identifier: "TraceRef" })

export type Ref = typeof Ref.Type

export class NotFound extends Schema.TaggedError<NotFound>()("PublicTraceNotFound", {
  trace: TraceRecording.PublicId
}, { httpApiStatus: 404 }) {}

export class BranchNotFound extends Schema.TaggedError<BranchNotFound>()("TraceBranchNotFound", {
  trace: TraceRecording.PublicId,
  leaf: NodeId
}, { httpApiStatus: 404 }) {}

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("TraceCursorNotFound", {
  cursor: TraceRecording.PublicId
}, { httpApiStatus: 404 }) {}

export const Preview = Schema.Struct({
  id: TraceRecording.PublicId,
  workload: WorkloadName,
  recordedAt: Time.EpochMillis,
  session: Schema.optional(SessionId),
  steps: Schema.Int,
  tools: Schema.Array(Tool.Name),
  firstUserMessage: Schema.optional(Schema.String),
  branches: Schema.Int,
  endUser: Schema.optional(EndUserId),
  labels: Labels.Labels,
  cost: Schema.optional(Pricing.Usd).annotateKey({
    description:
      "What the session's model calls cost, in USD. Absent on a session recorded before Measured Intelligence kept it."
  }),
  duration: Schema.optional(Time.Millis).annotateKey({
    description: "From the start of the session's first model call to the end of its last, in milliseconds. " +
      "Absent on a session recorded before Measured Intelligence kept it."
  })
}).annotate({ identifier: "TracePreview" })

export type Preview = typeof Preview.Type

export const Page = Paging.page("TracePage", Preview, TraceRecording.PublicId)

export type Page = typeof Page.Type

export const Call = Schema.Struct({
  ...ReplayTurn.RecordedCall.fields,
  request: Schema.optional(CallId)
}).annotate({
  identifier: "TraceConversationCall"
})

export type Call = typeof Call.Type

const Interruption = Schema.Struct({ reply: Message.Assistant }).annotate({
  identifier: "TraceConversationInterruption"
})

export const Step = Schema.Struct({
  id: NodeId,
  node: MessageNode.MessageNode,
  calls: Schema.Array(Call),
  interrupted: Schema.optional(Interruption)
}).annotate({ identifier: "TraceConversationStep" })

export type Step = typeof Step.Type

const TasksetOf = Schema.Struct({
  id: TasksetId,
  name: TasksetName,
  leaf: NodeId
}).annotate({ identifier: "TraceConversationTaskset" })

const Conversation = Schema.Struct({
  leaf: NodeId,
  tools: Schema.Array(Tool.Tool),
  continuedBy: Schema.Array(NodeId),
  tasksets: Schema.Array(TasksetOf),
  steps: Schema.Array(Step)
}).annotate({ identifier: "TraceConversation" })

export type Conversation = typeof Conversation.Type

export const Detail = Schema.Struct({
  preview: Preview,
  info: AmbralInfo.AmbralInfo,
  status: TraceRecording.Status,
  settledAt: Schema.optional(Time.EpochMillis),
  turns: Schema.Int,
  latest: Schema.optional(NodeId),
  scenario: Schema.optional(ScenarioId).annotateKey({
    description: "The scenario an eval trace's run reported its session as, once its suite reported it. Absent for " +
      "a production trace, and for a session no report named under its workload."
  }),
  branches: Schema.Array(Conversation),
  unplaced: Schema.Array(ModelCall.ModelCall),
  unplacedRequests: Schema.optional(Schema.Array(Schema.NullOr(CallId))).annotateKey({
    description: "Request ids in the order of unplaced calls. A null entry means the id was not recorded."
  })
}).check(TraceRecording.settledAtMatchesStatus).annotate({ identifier: "TraceDetail" })

export type Detail = typeof Detail.Type

export type Located = Data.TaggedEnum<{
  Placed: { readonly branch: Conversation; readonly step: NodeId; readonly call: Call }
  Unplaced: { readonly call: Call }
}>

export const Located = Data.taggedEnum<Located>()

export const unplacedCalls = (
  { unplaced, unplacedRequests }: Pick<Detail, "unplaced" | "unplacedRequests">
): ReadonlyArray<Call> =>
  unplaced.map((call, index) => {
    const request = unplacedRequests?.[index]

    return request == null ? { call } : { call, request }
  })

export const locate = (
  detail: Pick<Detail, "branches" | "unplaced" | "unplacedRequests">,
  request: CallId
): Option.Option<Located> => {
  for (const branch of detail.branches) {
    for (const { calls, id } of branch.steps) {
      const call = Arr.findFirst(calls, (entry) => entry.request === request)

      if (Option.isSome(call)) return Option.some(Located.Placed({ branch, step: id, call: call.value }))
    }
  }

  return Option.map(
    Arr.findFirst(detail.unplaced, (_, index) => detail.unplacedRequests?.[index] === request),
    (call) => Located.Unplaced({ call: { call, request } })
  )
}

export const Filter = Schema.Struct({
  workload: Schema.optional(WorkloadName),
  endUser: Schema.optional(EndUserId),
  label: Schema.optional(Labels.Filters),
  since: Schema.optional(Time.EpochMillis).annotateKey({ description: "Only those recorded at or after it." }),
  sort: Schema.optional(Paging.ByTime)
}).annotate({ identifier: "TraceFilter" })

export type Filter = typeof Filter.Type
