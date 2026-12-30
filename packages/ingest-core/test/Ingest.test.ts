import { describe, expect, it } from "@effect/vitest"
import { Ids as EvalsIds } from "@measuredintelligence/evals-core/schemas"
import { Ingest, Otlp } from "@measuredintelligence/ingest-core"
import { Ids, IngestCall } from "@measuredintelligence/ingest-core/schemas"
import { Data, Result, Schema } from "effect"

const AnyValue = Data.taggedEnum<Otlp.AnyValue>()

const TRACE_ID = Otlp.TraceId.make("0123456789abcdef0123456789abcdef")

const SPAN_ID_1 = Otlp.SpanId.make("1111111111111111")

const SPAN_ID_2 = Otlp.SpanId.make("2222222222222222")

const str = (key: string, value: string): Otlp.KeyValue => ({ key, value: AnyValue.String({ value }) })

const spanWith = (
  attributes: ReadonlyArray<Otlp.KeyValue>,
  overrides: Partial<Otlp.Span> = {}
): Otlp.Span => ({
  traceId: TRACE_ID,
  spanId: SPAN_ID_2,
  parentSpanId: SPAN_ID_1,
  name: "llm.call",
  kind: 3,
  startTimeUnixNano: 1_710_000_000_000_000_000n,
  endTimeUnixNano: 1_710_000_001_000_000_000n,
  attributes,
  events: [],
  ...overrides
})

const dialectFixtures: Readonly<Record<IngestCall.SpanDialect, Otlp.Span>> = {
  gen_ai: spanWith([
    str("gen_ai.operation.name", "chat"),
    str("gen_ai.request.model", "gpt-4o"),
    str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Hi" }] }])),
    str("gen_ai.output.messages", JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: "Hello!" }] }]))
  ]),
  openinference: spanWith([
    str("openinference.span.kind", "LLM"),
    str("llm.model_name", "gpt-4o"),
    str("llm.input_messages.0.message.role", "user"),
    str("llm.input_messages.0.message.content", "Hi"),
    str("llm.output_messages.0.message.role", "assistant"),
    str("llm.output_messages.0.message.content", "Hello!")
  ]),
  vercel_ai: spanWith([
    str("ai.operationId", "ai.generateText.doGenerate"),
    str("ai.model.id", "gpt-4o"),
    str("ai.prompt.messages", JSON.stringify([{ role: "user", content: "Hi" }])),
    str("ai.response.text", "Hello!")
  ]),
  langfuse: spanWith([
    str("langfuse.observation.type", "generation"),
    str("langfuse.observation.model.name", "gpt-4o"),
    str("langfuse.observation.input", JSON.stringify([{ role: "user", content: "Hi" }])),
    str("langfuse.observation.output", "Hello!")
  ]),
  braintrust: spanWith([
    str("braintrust.span_attributes", JSON.stringify({ type: "llm" })),
    str("braintrust.metadata", JSON.stringify({ model: "gpt-4o" })),
    str("braintrust.input_json", JSON.stringify([{ role: "user", content: "Hi" }])),
    str("braintrust.output_json", JSON.stringify([{ message: { role: "assistant", content: "Hello!" } }]))
  ]),
  openllmetry: spanWith([
    str("gen_ai.request.model", "gpt-4o"),
    str("gen_ai.prompt.0.role", "user"),
    str("gen_ai.prompt.0.content", "Hi"),
    str("gen_ai.completion.0.role", "assistant"),
    str("gen_ai.completion.0.content", "Hello!")
  ])
}

describe("Ingest", () => {
  it.each(IngestCall.SpanDialect.literals)("extracts a valid IngestedCall for dialect %s", (dialect) => {
    const span = dialectFixtures[dialect]
    const batch = Ingest.extractOtlp({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] })

    expect(batch.calls).toHaveLength(1)
    expect(batch.calls[0]?.dialect).toBe(dialect)
    expect(batch.calls[0]?.externalSpanId).toBe(Ids.ExternalSpanId.make(`${TRACE_ID}:${SPAN_ID_2}`))
    expect(Schema.is(IngestCall.IngestedCall)(batch.calls[0])).toBe(true)
    expect(batch.calls[0]?.recorded.call.endpoint).toBe("otlp")
    expect(batch.dropped).toEqual(IngestCall.emptyDroppedCounts())
  })

  it("harvests resource and parent span context into child LLM spans", () => {
    const rootSpan = spanWith(
      [
        str("gen_ai.operation.name", "invoke_agent"),
        str("gen_ai.conversation.id", "conv_12345678"),
        str("enduser.id", "alice@example.com"),
        str("measured.labels.env", "prod"),
        str("measured.model", "openai/gpt-4o")
      ],
      { spanId: SPAN_ID_1, parentSpanId: undefined, name: "invoke_agent support" }
    )

    const httpSpan = spanWith([str("http.method", "GET")], {
      spanId: Otlp.SpanId.make("3333333333333333"),
      name: "GET /orders"
    })

    const batch = Ingest.extractOtlp({
      resourceSpans: [{
        resource: { attributes: [str("service.name", "support-agent")] },
        scopeSpans: [{ spans: [dialectFixtures.gen_ai, rootSpan, httpSpan] }]
      }]
    })

    expect(batch.calls).toHaveLength(1)
    const call = batch.calls[0]!
    expect(call.session).toEqual({ id: "conv_12345678", via: "gen_ai.conversation.id" })
    expect(call.endUser).toBe("alice@example.com")
    expect(call.labels).toEqual({ env: "prod" })
    expect(batch.catalogModelHints.get(call.externalSpanId)).toBe(EvalsIds.ModelId.make("openai/gpt-4o"))
    expect(batch.dropped.not_llm_span).toBe(2)
  })

  it("classifies content-off LLM spans as missing_content and ignores invalid session ids", () => {
    const contentOff = spanWith([
      str("gen_ai.operation.name", "chat"),
      str("gen_ai.request.model", "gpt-4o"),
      str("session.id", "bad id with spaces")
    ])

    const batch = Ingest.extractOtlp({
      resourceSpans: [{ scopeSpans: [{ spans: [contentOff] }] }]
    })

    expect(batch.calls).toHaveLength(0)
    expect(batch.dropped.missing_content).toBe(1)

    const badSessionLlm = spanWith([
      ...dialectFixtures.gen_ai.attributes,
      str("session.id", "short")
    ])

    const extracted = Ingest.extractOtlp({
      resourceSpans: [{ scopeSpans: [{ spans: [badSessionLlm] }] }]
    })

    expect(extracted.calls).toHaveLength(1)
    expect(extracted.calls[0]?.session).toBeUndefined()
    expect(extracted.calls[0]?.traceKey).toBe(TRACE_ID)
  })

  it("decodes OTLP JSON end-to-end through Otlp.decodeJson and Ingest.extractOtlp", () => {
    const raw = {
      resourceSpans: [{
        scopeSpans: [{
          spans: [{
            traceId: TRACE_ID,
            spanId: SPAN_ID_2,
            name: "chat gpt-4o",
            kind: 3,
            startTimeUnixNano: "1710000000000000000",
            endTimeUnixNano: "1710000001000000000",
            attributes: [
              { key: "gen_ai.operation.name", value: { stringValue: "chat" } },
              { key: "gen_ai.request.model", value: { stringValue: "gpt-4o" } },
              {
                key: "gen_ai.input.messages",
                value: { stringValue: JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Ping" }] }]) }
              },
              {
                key: "gen_ai.output.messages",
                value: {
                  stringValue: JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: "Pong" }] }])
                }
              },
              { key: "gen_ai.usage.input_tokens", value: { intValue: "10" } },
              { key: "gen_ai.usage.output_tokens", value: { intValue: "5" } }
            ]
          }]
        }]
      }]
    }

    const decoded = Otlp.decodeJson(raw)
    expect(Result.isSuccess(decoded)).toBe(true)

    if (Result.isSuccess(decoded)) {
      const batch = Ingest.extractOtlp(decoded.success)

      expect(batch.calls).toHaveLength(1)
      expect(batch.calls[0]?.messages).toEqual([{ role: "user", content: "Ping" }])
      expect(batch.calls[0]?.reply).toEqual({ role: "assistant", content: "Pong" })
      expect(batch.calls[0]?.recorded.call.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5 })
    }
  })

  it("dispatches Braintrust and Langfuse export rows through the single rowAdapters registry", () => {
    const bt = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-1",
        root_span_id: "bt-root-1",
        span_attributes: { type: "llm" },
        metadata: { model: "gpt-4o" },
        input: [{ role: "user", content: "Hi" }],
        output: [{ message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }],
        metrics: { prompt_tokens: 10, completion_tokens: 5, start: 1710000000, end: 1710000001 }
      },
      {
        id: "bt-2",
        span_attributes: { type: "tool" }
      }
    ])

    expect(bt.calls).toHaveLength(1)
    expect(bt.calls[0]?.dialect).toBe("braintrust_export")
    expect(bt.dropped.not_llm_span).toBe(1)

    const lf = Ingest.extractRows("langfuse_export", [
      {
        id: "lf-1",
        trace_id: "lf-trace-1",
        type: "GENERATION",
        provided_model_name: "claude-3-5-sonnet",
        input: [{ role: "user", content: "Hi" }],
        output: "Hello",
        start_time: "2026-04-01 12:00:00.000000",
        end_time: "2026-04-01 12:00:01.000000"
      },
      {
        id: "lf-2",
        trace_id: "lf-trace-1",
        type: "SPAN"
      }
    ])

    expect(lf.calls).toHaveLength(1)
    expect(lf.calls[0]?.dialect).toBe("langfuse_export")
    expect(lf.dropped.not_llm_span).toBe(1)
  })

  it("hashes overly long trace keys deterministically", () => {
    const longKey = "a".repeat(400)
    const normalized = Ingest.normalizeTraceKey(longKey)

    expect(normalized).toHaveLength(32)
    expect(Ingest.normalizeTraceKey(longKey)).toBe(normalized)
  })

  it("classifies non-LLM GenAI and vendor wrapper operations with gen_ai.request.model as not_llm_span", () => {
    const embeddingSpan = spanWith([
      str("gen_ai.operation.name", "embeddings"),
      str("gen_ai.request.model", "text-embedding-3-small")
    ])

    const agentSpan = spanWith(
      [
        str("gen_ai.operation.name", "invoke_agent"),
        str("gen_ai.request.model", "gpt-4o")
      ],
      { spanId: SPAN_ID_1 }
    )

    const vercelWrapper = spanWith(
      [
        str("ai.operationId", "ai.generateText"),
        str("gen_ai.request.model", "gpt-4o")
      ],
      { spanId: Otlp.SpanId.make("3333333333333333") }
    )

    const batch = Ingest.extractOtlp({
      resourceSpans: [{ scopeSpans: [{ spans: [embeddingSpan, agentSpan, vercelWrapper] }] }]
    })

    expect(batch.calls).toHaveLength(0)
    expect(batch.dropped.not_llm_span).toBe(3)
    expect(batch.dropped.missing_content).toBe(0)
  })

  it("applies span > root > resource precedence, isolates sibling labels and hints, splits key:value tags, and overrides labels at MAX_LABELS", () => {
    const maxResourceLabels = Array.from({ length: 16 }, (_, idx) => str(`measured.labels.k${idx}`, `res-${idx}`))

    const rootSpan = spanWith(
      [
        str("gen_ai.operation.name", "invoke_agent"),
        str("session.id", "root_sess_1234"),
        str("enduser.id", "root-user"),
        str("measured.model", "openai/gpt-4o"),
        {
          key: "tag.tags",
          value: AnyValue.Array({ values: [AnyValue.String({ value: "k0:root-0" })] })
        }
      ],
      { spanId: Otlp.SpanId.make("3333333333333333"), parentSpanId: undefined }
    )

    const spanA = spanWith(
      [
        str("gen_ai.operation.name", "chat"),
        str("gen_ai.request.model", "gpt-4o"),
        str("measured.labels.k1", "span-a-1"),
        str("measured.model", "openai/gpt-4o"),
        str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "A" }] }])),
        str("gen_ai.output.messages", JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: "1" }] }]))
      ],
      { spanId: SPAN_ID_1, parentSpanId: Otlp.SpanId.make("3333333333333333") }
    )

    const spanB = spanWith(
      [
        str("gen_ai.operation.name", "chat"),
        str("gen_ai.request.model", "claude-3-5-sonnet"),
        str("measured.model", "anthropic/claude-3-5-sonnet"),
        str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "B" }] }])),
        str("gen_ai.output.messages", JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: "2" }] }]))
      ],
      { spanId: SPAN_ID_2, parentSpanId: Otlp.SpanId.make("3333333333333333") }
    )

    const batch = Ingest.extractOtlp({
      resourceSpans: [{
        resource: {
          attributes: [
            str("session.id", "res_sess_9999"),
            str("enduser.id", "res-user"),
            str("measured.model", "google/gemini-2.5-pro"),
            ...maxResourceLabels
          ]
        },
        scopeSpans: [{ spans: [rootSpan, spanA, spanB] }]
      }]
    })

    expect(batch.calls).toHaveLength(2)
    const callA = batch.calls[0]!
    const callB = batch.calls[1]!

    // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: IngestSessionVia literal for session.id
    expect(callA.session).toEqual({ id: "root_sess_1234", via: "session_id" })
    expect(callA.endUser).toBe("root-user")
    expect(batch.catalogModelHints.get(callA.externalSpanId)).toBe(EvalsIds.ModelId.make("openai/gpt-4o"))
    expect(batch.catalogModelHints.get(callB.externalSpanId)).toBe(EvalsIds.ModelId.make("anthropic/claude-3-5-sonnet"))
    expect(callA.labels).toMatchObject({ k0: "root-0", k1: "span-a-1" })
    expect(callB.labels).toMatchObject({ k0: "root-0", k1: "res-1" })
  })

  it("lets measured.labels.* override vendor tags, merges both tag attributes, and isolates separate resourceSpans", () => {
    const span1 = spanWith(
      [
        ...dialectFixtures.gen_ai.attributes,
        str("measured.labels.env", "explicit-prod"),
        {
          key: "langfuse.trace.tags",
          value: AnyValue.Array({
            values: [AnyValue.String({ value: "env:vendor-staging" }), AnyValue.String({ value: "lf_tag" })]
          })
        },
        {
          key: "tag.tags",
          value: AnyValue.Array({ values: [AnyValue.String({ value: "oi_tag" })] })
        }
      ],
      { spanId: SPAN_ID_1 }
    )

    const span2 = spanWith(dialectFixtures.gen_ai.attributes, { spanId: SPAN_ID_2 })

    const batch = Ingest.extractOtlp({
      resourceSpans: [
        {
          resource: { attributes: [str("measured.labels.service", "svc-a"), str("measured.model", "openai/gpt-4o")] },
          scopeSpans: [{ spans: [span1] }]
        },
        {
          resource: {
            attributes: [str("measured.labels.service", "svc-b"), str("measured.model", "anthropic/claude-3-5-sonnet")]
          },
          scopeSpans: [{ spans: [span2] }]
        }
      ]
    })

    expect(batch.calls).toHaveLength(2)
    expect(batch.calls[0]?.labels).toEqual({ env: "explicit-prod", lf_tag: "", oi_tag: "", service: "svc-a" })
    expect(batch.calls[1]?.labels).toEqual({ service: "svc-b" })
    expect(batch.catalogModelHints.get(batch.calls[0]!.externalSpanId)).toBe(EvalsIds.ModelId.make("openai/gpt-4o"))
    expect(batch.catalogModelHints.get(batch.calls[1]!.externalSpanId)).toBe(
      EvalsIds.ModelId.make("anthropic/claude-3-5-sonnet")
    )
  })

  it("enforces session tier precedence across Langfuse, standard session.id, and vendor metadata", () => {
    const hybridLangfuseVercel = spanWith(
      [
        ...dialectFixtures.gen_ai.attributes,
        str("ai.telemetry.metadata.sessionId", "vercel_sess_1234"),
        str("langfuse.session.id", "lf_sess_5678")
      ],
      { spanId: SPAN_ID_1 }
    )

    const standardAndBraintrust = spanWith(
      [
        ...dialectFixtures.gen_ai.attributes,
        str("session.id", "std_sess_1234"),
        str("braintrust.metadata.session_id", "bt_sess_5678")
      ],
      { spanId: SPAN_ID_2 }
    )

    const batch = Ingest.extractOtlp({
      resourceSpans: [{
        scopeSpans: [{ spans: [hybridLangfuseVercel, standardAndBraintrust] }]
      }]
    })

    expect(batch.calls).toHaveLength(2)
    expect(batch.calls[0]?.session).toEqual({ id: "lf_sess_5678", via: "langfuse.session_id" })
    // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: IngestSessionVia literal for session.id
    expect(batch.calls[1]?.session).toEqual({ id: "std_sess_1234", via: "session_id" })
  })

  it("preserves measured.labels.* when adapter tags already fill the 16-label cap", () => {
    const sixteenTags = Array.from({ length: 16 }, (_, idx) => AnyValue.String({ value: `tag${idx}:val${idx}` }))

    const span = spanWith([
      ...dialectFixtures.gen_ai.attributes,
      { key: "tag.tags", value: AnyValue.Array({ values: sixteenTags }) },
      str("measured.labels.env", "prod")
    ])

    const batch = Ingest.extractOtlp({
      resourceSpans: [{ scopeSpans: [{ spans: [span] }] }]
    })

    expect(batch.calls).toHaveLength(1)
    const labels = batch.calls[0]?.labels
    expect(labels).toMatchObject({ env: "prod" })
    expect(Object.keys(labels ?? {})).toHaveLength(16)
  })

  it("falls through empty exception.message attributes and events to a later exception event", () => {
    const span = spanWith(
      [
        ...dialectFixtures.gen_ai.attributes,
        str("exception.message", "")
      ],
      {
        status: { code: "error" },
        events: [
          {
            name: "exception",
            attributes: [str("exception.message", "")]
          },
          {
            name: "exception",
            attributes: [
              str("exception.type", "RateLimitError"),
              str("exception.message", "Quota exceeded")
            ]
          }
        ]
      }
    )

    const batch = Ingest.extractOtlp({
      resourceSpans: [{ scopeSpans: [{ spans: [span] }] }]
    })

    expect(batch.calls).toHaveLength(1)
    expect(batch.calls[0]?.recorded.call.error).toEqual({
      type: "RateLimitError",
      message: "Quota exceeded"
    })
  })
})
