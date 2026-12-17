import { Schema, Struct } from "effect"
import { NodeId } from "../Ids.ts"
import { Message } from "../internal/verifiersMessage.ts"
import { Tool } from "../internal/verifiersTool.ts"
import type * as Time from "../Time.ts"
import * as Wire from "../Wire.ts"

const Floats = Schema.Array(Schema.Finite)

const ParentLink = Schema.Struct({
  node: NodeId,
  type: Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9._:-]{0,127}$/))
}).annotate({ identifier: "ParentLink" })

export const MessageNode = Schema.Struct({
  parent: Schema.optionalKey(Schema.NullOr(NodeId)),
  tools: Schema.optionalKey(Schema.Array(Tool)),
  semantic_parents: Schema.optionalKey(Schema.Array(ParentLink)),
  message: Message,
  sampled: Schema.optionalKey(Schema.Boolean),
  timestamp: Schema.optionalKey(Schema.Finite),
  token_ids: Schema.optionalKey(Schema.Array(Schema.Int)),
  mask: Schema.optionalKey(Schema.Array(Schema.Boolean)),
  is_content: Schema.optionalKey(Schema.Array(Schema.Boolean)),
  logprobs: Schema.optionalKey(Floats),
  advantages: Schema.optionalKey(Schema.NullOr(Floats)),
  reference_logprobs: Schema.optionalKey(Schema.NullOr(Floats)),
  trainer_logprobs: Schema.optionalKey(Schema.NullOr(Floats)),
  entropies: Schema.optionalKey(Schema.NullOr(Floats)),
  loss_weights: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Floats))),
  routed_experts: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  sampling_mask: Schema.optionalKey(Schema.NullOr(Schema.Json))
}).annotate({ identifier: "MessageNode" })

export type MessageNode = typeof MessageNode.Type

export const Placement = MessageNode.mapFields((fields) => Struct.omit(fields, ["message"]))

export type Placement = typeof Placement.Type

interface Stored {
  readonly parent?: NodeId | undefined
  readonly tools?: ReadonlyArray<Tool> | undefined
  readonly sampled: boolean
  readonly at?: Time.EpochMillis | undefined
}

export const fromStored = (stored: Stored & { readonly message: Message }): MessageNode => ({
  message: stored.message,
  ...placementOf(stored)
})

export const placementOf = (stored: Stored): Placement =>
  Wire.compact<Placement>({
    sampled: stored.sampled,
    parent: stored.parent,
    tools: stored.parent === undefined && stored.tools !== undefined && stored.tools.length > 0
      ? stored.tools
      : undefined,
    timestamp: stored.at === undefined ? undefined : stored.at / 1000
  })
