import { Ids as EvalsIds } from "@measuredintelligence/evals-core/schemas"
import { Match, Option, Predicate, Result, Schema } from "effect"
import * as Braintrust from "./Adapters/Braintrust.ts"
import * as BraintrustExport from "./Adapters/BraintrustExport.ts"
import * as GenAi from "./Adapters/GenAi.ts"
import * as Langfuse from "./Adapters/Langfuse.ts"
import * as LangfuseExport from "./Adapters/LangfuseExport.ts"
import * as OpenInference from "./Adapters/OpenInference.ts"
import * as OpenLLMetry from "./Adapters/OpenLLMetry.ts"
import * as VercelAi from "./Adapters/VercelAi.ts"
import type { ExternalSpanId, TraceKey } from "./Ids.ts"
import {
  type DropReason,
  emptyDroppedCounts,
  type IngestedCall,
  type RowDialect,
  type Session,
  SpanDialect
} from "./IngestCall.ts"
import type { RowExtractor, SpanAdapter, TraceContext } from "./internal/adapter.ts"
import { mergeLabels, normalizeTraceKey, soft, TrimmedEndUserId, TrimmedSessionId } from "./internal/ingestNormalize.ts"
import * as Otlp from "./Otlp.ts"

export { normalizeTraceKey }

const spanAdapters: Readonly<Record<SpanDialect, SpanAdapter>> = {
  gen_ai: GenAi.adapter,
  openinference: OpenInference.adapter,
  vercel_ai: VercelAi.adapter,
  langfuse: Langfuse.adapter,
  braintrust: Braintrust.adapter,
  openllmetry: OpenLLMetry.adapter
}

const rowAdapters: Readonly<Record<RowDialect, RowExtractor>> = {
  braintrust_export: BraintrustExport.extractRow,
  langfuse_export: LangfuseExport.extractRow
}

const ORDERED_SPAN_DIALECTS: ReadonlyArray<SpanDialect> = SpanDialect.literals

const GenericContextAttrs = Schema.Struct({
  "session.id": soft(TrimmedSessionId),
  "enduser.id": soft(TrimmedEndUserId),
  "user.id": soft(TrimmedEndUserId),
  "measured.model": soft(Schema.Trim.pipe(Schema.decodeTo(EvalsIds.ModelId)))
})

const decodeGenericContextAttrs = Schema.decodeUnknownOption(GenericContextAttrs)

const emptyContext = (traceKey: TraceKey): TraceContext => ({
  traceKey,
  session: Option.none(),
  endUser: Option.none(),
  labels: {},
  catalogModelHint: Option.none()
})

const sessionPriority = (session: Session): number =>
  Match.value(session.via).pipe(
    Match.when("gen_ai.conversation.id", () => 0),
    Match.when("langfuse.session_id", () => 1),
    Match.when("session_id", () => 3),
    Match.exhaustive
  )

const extractSpanContext = (attrs: Schema.JsonObject) => {
  const generic = Option.getOrElse(decodeGenericContextAttrs(attrs), (): typeof GenericContextAttrs.Type => ({}))

  let bestSession: Option.Option<Session> = Option.map(
    Option.fromUndefinedOr(generic["session.id"]),
    (id): Session => ({ id, via: "session_id" })
  )

  let bestPriority = Option.isSome(bestSession) ? 2 : 99
  let adapterEndUser: Option.Option<EvalsIds.EndUserId> = Option.none()
  const adapterLabelEntries: Array<readonly [string, string]> = []

  for (const dialect of ORDERED_SPAN_DIALECTS) {
    const contribution = spanAdapters[dialect].extractContext(attrs)

    if (Option.isSome(contribution.session)) {
      const rank = sessionPriority(contribution.session.value)

      if (rank < bestPriority) {
        bestSession = contribution.session
        bestPriority = rank
      }
    }

    if (Option.isNone(adapterEndUser) && Option.isSome(contribution.endUser)) adapterEndUser = contribution.endUser

    if (contribution.labels.length > 0) adapterLabelEntries.push(...contribution.labels)
  }

  const measuredEntries: Array<readonly [string, string]> = []

  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith("measured.labels.") && Predicate.isString(value)) {
      measuredEntries.push([key.slice("measured.labels.".length), value])
    }
  }

  const measuredLabels = mergeLabels({}, measuredEntries)
  const fallbackLabels = mergeLabels({}, adapterLabelEntries)

  const labels = mergeLabels(
    measuredLabels,
    Object.entries(fallbackLabels).filter(([key]) => !(key in measuredLabels))
  )

  const genericEndUser = Option.fromUndefinedOr(generic["enduser.id"] ?? generic["user.id"])

  return {
    session: bestSession,
    endUser: Option.orElse(genericEndUser, () => adapterEndUser),
    labels,
    catalogModelHint: Option.fromUndefinedOr(generic["measured.model"])
  }
}

const mergeFallbackSessionAndUser = (base: TraceContext, attrs: Schema.JsonObject): TraceContext => {
  const extracted = extractSpanContext(attrs)

  return {
    traceKey: base.traceKey,
    session: Option.orElse(base.session, () => extracted.session),
    endUser: Option.orElse(base.endUser, () => extracted.endUser),
    labels: base.labels,
    catalogModelHint: base.catalogModelHint
  }
}

const overrideContext = (base: TraceContext, attrs: Schema.JsonObject): TraceContext => {
  const extracted = extractSpanContext(attrs)

  return {
    traceKey: base.traceKey,
    session: Option.orElse(extracted.session, () => base.session),
    endUser: Option.orElse(extracted.endUser, () => base.endUser),
    labels: mergeLabels(base.labels, Object.entries(extracted.labels)),
    catalogModelHint: Option.orElse(extracted.catalogModelHint, () => base.catalogModelHint)
  }
}

export interface ExtractedBatch {
  readonly calls: ReadonlyArray<IngestedCall>
  readonly dropped: Readonly<Record<DropReason, number>>
  readonly catalogModelHints: ReadonlyMap<ExternalSpanId, EvalsIds.ModelId>
}

const extractSpan = (
  span: Otlp.Span,
  attrs: Schema.JsonObject,
  context: TraceContext
): Result.Result<IngestedCall, DropReason> => {
  for (const dialect of ORDERED_SPAN_DIALECTS) {
    const matched = spanAdapters[dialect].extract(span, attrs, context)

    if (Option.isSome(matched)) {
      return Result.map(matched.value, (call): IngestedCall => ({ ...call, dialect }))
    }
  }

  let fallbackMissingContent = false

  for (const dialect of ORDERED_SPAN_DIALECTS) {
    const classified = spanAdapters[dialect].classifyUnmatched(attrs)

    if (Option.isNone(classified)) continue

    const immediate = Match.value(classified.value).pipe(
      Match.when("missing_content", (reason): Option.Option<DropReason> => Option.some(reason)),
      Match.when("not_llm_span", (reason): Option.Option<DropReason> => Option.some(reason)),
      Match.when("fallback_missing_content", (): Option.Option<DropReason> => Option.none()),
      Match.exhaustive
    )

    if (Option.isSome(immediate)) return Result.fail(immediate.value)

    fallbackMissingContent = true
  }

  return Result.fail(fallbackMissingContent ? "missing_content" : "not_llm_span")
}

interface IndexedSpan {
  readonly span: Otlp.Span
  readonly attrs: Schema.JsonObject
  readonly resourceAttrs: Option.Option<Schema.JsonObject>
}

export const extractOtlp = (traces: Otlp.ExportTraces): ExtractedBatch => {
  const spansByTrace = new Map<string, Array<IndexedSpan>>()

  for (const resourceSpans of traces.resourceSpans) {
    const resourceAttrs = resourceSpans.resource !== undefined
      ? Option.some(Otlp.attributesAsJson(resourceSpans.resource.attributes))
      : Option.none()

    for (const scopeSpans of resourceSpans.scopeSpans) {
      for (const span of scopeSpans.spans) {
        const entry: IndexedSpan = { span, attrs: Otlp.attributesAsJson(span.attributes), resourceAttrs }
        const list = spansByTrace.get(span.traceId)

        if (list !== undefined) list.push(entry)
        else spansByTrace.set(span.traceId, [entry])
      }
    }
  }

  const calls: Array<IngestedCall> = []
  const dropped = emptyDroppedCounts()
  const catalogModelHints = new Map<ExternalSpanId, EvalsIds.ModelId>()

  for (const [traceId, spans] of spansByTrace) {
    let rootContext = emptyContext(normalizeTraceKey(traceId))

    for (const { attrs, span } of spans) {
      if (span.parentSpanId === undefined) rootContext = overrideContext(rootContext, attrs)
    }

    let fallbackContext = rootContext

    for (const { attrs, span } of spans) {
      if (span.parentSpanId !== undefined) fallbackContext = mergeFallbackSessionAndUser(fallbackContext, attrs)
    }

    for (const { attrs, resourceAttrs, span } of spans) {
      const withResource = Option.match(resourceAttrs, {
        onNone: () => emptyContext(fallbackContext.traceKey),
        onSome: (resAttrs) => overrideContext(emptyContext(fallbackContext.traceKey), resAttrs)
      })

      const withRoot: TraceContext = {
        traceKey: fallbackContext.traceKey,
        session: Option.orElse(fallbackContext.session, () => withResource.session),
        endUser: Option.orElse(fallbackContext.endUser, () => withResource.endUser),
        labels: mergeLabels(withResource.labels, Object.entries(rootContext.labels)),
        catalogModelHint: Option.orElse(rootContext.catalogModelHint, () => withResource.catalogModelHint)
      }

      const spanContext = overrideContext(withRoot, attrs)
      const extracted = extractSpan(span, attrs, spanContext)

      if (Result.isSuccess(extracted)) {
        calls.push(extracted.success)

        if (Option.isSome(spanContext.catalogModelHint)) {
          catalogModelHints.set(extracted.success.externalSpanId, spanContext.catalogModelHint.value)
        }
      } else {
        dropped[extracted.failure] += 1
      }
    }
  }

  return { calls, dropped, catalogModelHints }
}

export const extractRows = (
  dialect: RowDialect,
  rows: ReadonlyArray<Schema.Json>
): ExtractedBatch => {
  const extractor = rowAdapters[dialect]
  const calls: Array<IngestedCall> = []
  const dropped = emptyDroppedCounts()

  for (const row of rows) {
    const extracted = extractor(row)

    if (Result.isSuccess(extracted)) calls.push({ ...extracted.success, dialect })
    else dropped[extracted.failure] += 1
  }

  return { calls, dropped, catalogModelHints: new Map() }
}
