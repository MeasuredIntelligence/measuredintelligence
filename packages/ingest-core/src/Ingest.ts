import { Ids as EvalsIds } from "@measuredintelligence/evals-core/schemas"
import { Match, Option, Predicate, Record as Rec, Result, Schema } from "effect"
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
import {
  mergeLabels,
  normalizeTraceKey,
  soft,
  StringArrayCoerced,
  tagEntries,
  TrimmedEndUserId,
  TrimmedSessionId
} from "./internal/ingestNormalize.ts"
import { END_USER_ATTR_KEYS, sessionViaAttrKeys } from "./internal/sessionAttrs.ts"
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

const ORDERED_SESSION_VIAS = Rec.keys(sessionViaAttrKeys)

const decodeSessionId = Schema.decodeUnknownOption(TrimmedSessionId)

const decodeEndUserId = Schema.decodeUnknownOption(TrimmedEndUserId)

const ContextMetaAttrs = Schema.Struct({
  "langfuse.trace.tags": soft(StringArrayCoerced),
  "tag.tags": soft(StringArrayCoerced),
  "measured.model": soft(Schema.Trim.pipe(Schema.decodeTo(EvalsIds.ModelId)))
})

const decodeContextMetaAttrs = Schema.decodeUnknownOption(ContextMetaAttrs)

const emptyContext = (traceKey: TraceKey): TraceContext => ({
  traceKey,
  session: Option.none(),
  endUser: Option.none(),
  labels: {},
  catalogModelHint: Option.none()
})

const sessionFromAttrs = (attrs: Schema.JsonObject): Option.Option<Session> => {
  for (const via of ORDERED_SESSION_VIAS) {
    for (const key of sessionViaAttrKeys[via]) {
      const valid = decodeSessionId(attrs[key])

      if (Option.isSome(valid)) return Option.some({ id: valid.value, via })
    }
  }

  return Option.none()
}

const endUserFromAttrs = (attrs: Schema.JsonObject): Option.Option<EvalsIds.EndUserId> => {
  for (const key of END_USER_ATTR_KEYS) {
    const valid = decodeEndUserId(attrs[key])

    if (Option.isSome(valid)) return valid
  }

  return Option.none()
}

const extractContextMeta = (attrs: Schema.JsonObject) => {
  const decoded = Option.getOrElse(decodeContextMetaAttrs(attrs), (): typeof ContextMetaAttrs.Type => ({}))
  const entries: Array<readonly [string, string]> = []

  if (decoded["langfuse.trace.tags"] !== undefined) entries.push(...tagEntries(decoded["langfuse.trace.tags"]))

  if (decoded["tag.tags"] !== undefined) entries.push(...tagEntries(decoded["tag.tags"]))

  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith("measured.labels.") && Predicate.isString(value)) {
      entries.push([key.slice("measured.labels.".length), value])
    }
  }

  return {
    labels: mergeLabels({}, entries),
    catalogModelHint: Option.fromUndefinedOr(decoded["measured.model"])
  }
}

const mergeFallbackSessionAndUser = (base: TraceContext, attrs: Schema.JsonObject): TraceContext => ({
  traceKey: base.traceKey,
  session: Option.orElse(base.session, () => sessionFromAttrs(attrs)),
  endUser: Option.orElse(base.endUser, () => endUserFromAttrs(attrs)),
  labels: base.labels,
  catalogModelHint: base.catalogModelHint
})

const overrideContext = (base: TraceContext, attrs: Schema.JsonObject): TraceContext => {
  const { catalogModelHint, labels } = extractContextMeta(attrs)

  return {
    traceKey: base.traceKey,
    session: Option.orElse(sessionFromAttrs(attrs), () => base.session),
    endUser: Option.orElse(endUserFromAttrs(attrs), () => base.endUser),
    labels: mergeLabels(base.labels, Object.entries(labels)),
    catalogModelHint: Option.orElse(catalogModelHint, () => base.catalogModelHint)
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
