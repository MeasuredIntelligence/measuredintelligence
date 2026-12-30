import type { Ids as EvalsIds, Labels } from "@measuredintelligence/evals-core/schemas"
import type { Option, Result, Schema } from "effect"
import type { TraceKey } from "../Ids.ts"
import type { DropReason, IngestedCall, Session } from "../IngestCall.ts"
import type * as Otlp from "../Otlp.ts"

export type ExtractedCall = Omit<IngestedCall, "dialect">

export interface TraceContext {
  readonly traceKey: TraceKey
  readonly session: Option.Option<Session>
  readonly endUser: Option.Option<EvalsIds.EndUserId>
  readonly labels: Labels.Labels
  readonly catalogModelHint: Option.Option<EvalsIds.ModelId>
}

export type UnmatchedSpan = Extract<DropReason, "missing_content" | "not_llm_span"> | "fallback_missing_content"

export interface SpanAdapter {
  readonly extract: (
    span: Otlp.Span,
    attrs: Schema.JsonObject,
    context: TraceContext
  ) => Option.Option<Result.Result<ExtractedCall, DropReason>>
  readonly classifyUnmatched: (attrs: Schema.JsonObject) => Option.Option<UnmatchedSpan>
}

export type RowExtractor = (raw: Schema.Json) => Result.Result<ExtractedCall, DropReason>
