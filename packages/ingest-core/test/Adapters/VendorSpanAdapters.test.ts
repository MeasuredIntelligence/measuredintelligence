import { describe, expect, it } from "@effect/vitest"
import { Ingest, Otlp } from "@measuredintelligence/ingest-core"
import { IngestCall } from "@measuredintelligence/ingest-core/schemas"
import { Data, Schema } from "effect"

const AnyValue = Data.taggedEnum<Otlp.AnyValue>()

const str = (key: string, value: string): Otlp.KeyValue => ({
  key,
  value: AnyValue.String({ value })
})

const int = (key: string, value: bigint): Otlp.KeyValue => ({
  key,
  value: AnyValue.Int({ value })
})

const dbl = (key: string, value: number): Otlp.KeyValue => ({
  key,
  value: AnyValue.Double({ value })
})

const strArr = (key: string, values: ReadonlyArray<string>): Otlp.KeyValue => ({
  key,
  value: AnyValue.Array({ values: values.map((value) => AnyValue.String({ value })) })
})

const kvList = (key: string, values: ReadonlyArray<Otlp.KeyValue>): Otlp.KeyValue => ({
  key,
  value: AnyValue.KvList({ values })
})

const makeSpan = (overrides: {
  readonly spanId?: string
  readonly parentSpanId?: string
  readonly name?: string
  readonly startTimeUnixNano?: bigint
  readonly endTimeUnixNano?: bigint
  readonly attributes?: ReadonlyArray<Otlp.KeyValue>
  readonly events?: ReadonlyArray<Otlp.Event>
  readonly status?: Otlp.Status
}): Otlp.Span => ({
  traceId: Otlp.TraceId.make("0123456789abcdef0123456789abcdef"),
  spanId: Otlp.SpanId.make(overrides.spanId ?? "0123456789abcdef"),
  parentSpanId: overrides.parentSpanId !== undefined ? Otlp.SpanId.make(overrides.parentSpanId) : undefined,
  name: overrides.name ?? "llm.call",
  kind: 3,
  startTimeUnixNano: overrides.startTimeUnixNano ?? 1_700_000_000_000_000_000n,
  endTimeUnixNano: overrides.endTimeUnixNano ?? 1_700_000_002_500_000_000n,
  attributes: overrides.attributes ?? [],
  events: overrides.events ?? [],
  status: overrides.status
})

const isIngestedCall = Schema.is(IngestCall.IngestedCall)

const extractSpans = (spans: ReadonlyArray<Otlp.Span>): Ingest.ExtractedBatch =>
  Ingest.extractOtlp({ resourceSpans: [{ scopeSpans: [{ spans }] }] })

const expectSuccess = (spans: ReadonlyArray<Otlp.Span>): IngestCall.IngestedCall => {
  const batch = extractSpans(spans)

  expect(batch.calls).toHaveLength(1)
  const call = batch.calls[0]!
  expect(isIngestedCall(call)).toBe(true)

  return call
}

const expectDropped = (span: Otlp.Span, reason: IngestCall.DropReason) => {
  const batch = extractSpans([span])

  expect(batch.calls).toHaveLength(0)
  expect(batch.dropped[reason]).toBe(1)
}

describe("Langfuse span adapter", () => {
  it("extracts v3/v4 generation with mutually-exclusive usage, cost, tools, sampling, TTFT, and session", () => {
    const startMs = 1_700_000_000_000
    const completionStartIso = new Date(startMs + 425).toISOString()

    const span = makeSpan({
      startTimeUnixNano: BigInt(startMs) * 1_000_000n,
      endTimeUnixNano: BigInt(startMs + 2000) * 1_000_000n,
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.model.name", "gpt-4o-2024-11-20"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            system: "Be concise.",
            messages: [
              { role: "user", content: "What is the weather in Tokyo?" }
            ],
            tools: [
              {
                type: "function",
                function: {
                  name: "get_weather",
                  description: "Fetch weather",
                  parameters: { type: "object", properties: { city: { type: "string" } } }
                }
              }
            ]
          })
        ),
        str(
          "langfuse.observation.output",
          JSON.stringify({
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_wx_1",
                type: "function",
                function: { name: "get_weather", arguments: { city: "Tokyo" } }
              }
            ]
          })
        ),
        str(
          "langfuse.observation.model.parameters",
          JSON.stringify({ temperature: "0.2", max_tokens: 512, top_p: 0.9 })
        ),
        str(
          "langfuse.observation.usage_details",
          JSON.stringify({
            input: 100,
            cache_creation_input_tokens: 50,
            cache_read_input_tokens: 200,
            output: 40,
            output_reasoning_tokens: 30
          })
        ),
        str(
          "langfuse.observation.cost_details",
          JSON.stringify({ input: 0.001, output: 0.002, total: 0.0035 })
        ),
        str("langfuse.observation.completion_start_time", completionStartIso),
        str("langfuse.session.id", "lf_session_123456"),
        str("langfuse.user.id", "user_42")
      ]
    })

    const call = expectSuccess([span])

    expect(call.dialect).toBe("langfuse")
    expect(call.recorded.call.endpoint).toBe("otlp")
    expect(call.model).toBe("gpt-4o-2024-11-20")
    expect(call.messages).toEqual([
      { role: "system", content: "Be concise." },
      { role: "user", content: "What is the weather in Tokyo?" }
    ])
    expect(call.reply).toEqual({
      role: "assistant",
      tool_calls: [
        {
          id: "call_wx_1",
          type: "function",
          name: "get_weather",
          arguments: "{\"city\":\"Tokyo\"}"
        }
      ]
    })
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools).toHaveLength(1)
    expect(call.tools[0]?.name).toBe("get_weather")
    expect(call.recorded.call.finish_reason).toBe("tool_calls")
    expect(call.recorded.call.sampling).toEqual({
      temperature: 0.2,
      max_tokens: 512,
      top_p: 0.9
    })
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 150,
      completion_tokens: 70,
      cached_input_tokens: 200,
      reasoning_tokens: 30,
      cost: 0.0035
    })
    expect(call.recorded.firstTokenMs).toBe(425)
    expect(call.session).toBe("lf_session_123456")
    expect(call.endUser).toBe("user_42")
  })

  it("handles Anthropic message shapes, sums cost_details when total is absent, and omits cost when empty", () => {
    const withBuckets = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("gen_ai.response.model", "claude-sonnet-4-20250514"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            system: [{ type: "text", text: "System prompt" }],
            messages: [
              { role: "user", content: "Check weather" },
              {
                role: "assistant",
                content: [
                  { type: "thinking", thinking: "Need tool" },
                  { type: "tool_use", id: "toolu_1", name: "weather", input: { city: "NYC" } }
                ]
              },
              {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "72F" }]
              }
            ]
          })
        ),
        str(
          "langfuse.observation.output",
          JSON.stringify({
            type: "message",
            stop_reason: "end_turn",
            content: [
              { type: "thinking", thinking: "Sunny day" },
              { type: "text", text: "It is 72F in NYC." }
            ]
          })
        ),
        str(
          "langfuse.observation.usage_details",
          JSON.stringify({
            input: 80,
            input_cached_tokens: 120,
            output: 25,
            reasoning_tokens: 15
          })
        ),
        str(
          "langfuse.observation.cost_details",
          JSON.stringify({ input: 0.001, output: 0.002 })
        ),
        str("session.id", "generic_session_99")
      ]
    })

    const call = expectSuccess([withBuckets])

    expect(call.model).toBe("claude-sonnet-4-20250514")
    expect(call.toolsCaptured).toBe(false)
    expect(call.messages).toHaveLength(4)
    expect(call.messages[0]).toEqual({ role: "system", content: "System prompt" })
    expect(call.messages[3]).toEqual({ role: "tool", tool_call_id: "toolu_1", content: "72F" })
    expect(call.reply?.content).toBe("It is 72F in NYC.")
    expect(call.reply?.reasoning_content).toBe("Sunny day")
    expect(call.recorded.call.finish_reason).toBe("stop")
    expect(call.recorded.call.usage?.prompt_tokens).toBe(80)
    expect(call.recorded.call.usage?.cached_input_tokens).toBe(120)
    expect(call.recorded.call.usage?.completion_tokens).toBe(40)
    expect(call.recorded.call.usage?.reasoning_tokens).toBe(15)
    expect(call.recorded.call.usage?.cost).toBeCloseTo(0.003, 10)
    expect(call.session).toBe("generic_session_99")

    const withEmptyCost = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.input", "42"),
        str("langfuse.observation.output", "The answer is 42."),
        str("langfuse.observation.usage_details", JSON.stringify({ input: 10, output: 5 })),
        str("langfuse.observation.cost_details", JSON.stringify({}))
      ]
    })

    const callNoCost = expectSuccess([withEmptyCost])

    expect(callNoCost.messages).toEqual([{ role: "user", content: "42" }])
    expect(callNoCost.reply).toEqual({ role: "assistant", content: "The answer is 42." })
    expect(callNoCost.recorded.call.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5 })
    expect("cost" in (callNoCost.recorded.call.usage ?? {})).toBe(false)
  })

  it("matches untyped generation spans, classifies non-generation spans as not_llm_span, and handles missing or malformed content", () => {
    const rootContextSpan = makeSpan({
      spanId: "1111111111111111",
      attributes: [
        str("langfuse.observation.type", "span"),
        str("gen_ai.conversation.id", "ctx_session_01"),
        str("enduser.id", "ctx_user")
      ]
    })

    const untyped = makeSpan({
      spanId: "2222222222222222",
      parentSpanId: "1111111111111111",
      attributes: [
        str("langfuse.observation.input", "Summarize this."),
        str("langfuse.observation.model.name", "gpt-4o-mini"),
        str("langfuse.observation.output", "Short summary.")
      ]
    })

    const untypedCall = expectSuccess([rootContextSpan, untyped])

    expect(untypedCall.dialect).toBe("langfuse")
    expect(untypedCall.messages).toEqual([{ role: "user", content: "Summarize this." }])
    expect(untypedCall.reply).toEqual({ role: "assistant", content: "Short summary." })
    expect(untypedCall.session).toBe("ctx_session_01")
    expect(untypedCall.endUser).toBe("ctx_user")

    const nonGeneration = makeSpan({
      attributes: [
        str("langfuse.observation.type", "span"),
        str("gen_ai.request.model", "gpt-4o"),
        str("langfuse.observation.input", "foo"),
        str("langfuse.observation.output", "bar")
      ]
    })

    expectDropped(nonGeneration, "not_llm_span")

    const emptyGen = makeSpan({
      attributes: [str("langfuse.observation.type", "generation")]
    })

    expectDropped(emptyGen, "missing_content")

    const badMessages = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.input", "[1, 2, 3]")
      ]
    })

    expectDropped(badMessages, "malformed_messages")

    const emptyVendor = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.input", "{}"),
        str("langfuse.observation.output", JSON.stringify({ role: "assistant", content: "" }))
      ]
    })

    expectDropped(emptyVendor, "missing_content")
  })

  it("falls back to gen_ai.usage when usage_details is empty, decodes double-encoded completion_start_time, preserves literal null input, and lets hybrid generation spans fall through", () => {
    const startMs = Date.parse("2025-01-01T00:00:00.000Z")

    const span = makeSpan({
      startTimeUnixNano: BigInt(startMs) * 1_000_000n,
      endTimeUnixNano: BigInt(startMs + 3000) * 1_000_000n,
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.input", "null"),
        str("langfuse.observation.output", "Literal null received."),
        str("langfuse.observation.usage_details", "{}"),
        str("langfuse.observation.cost_details", JSON.stringify({ total: 0.0012 })),
        int("gen_ai.usage.input_tokens", 120n),
        int("gen_ai.usage.cache_read.input_tokens", 20n),
        int("gen_ai.usage.output_tokens", 30n),
        str("langfuse.observation.completion_start_time", "\"2025-01-01T00:00:01.250Z\"")
      ]
    })

    const call = expectSuccess([span])

    expect(call.dialect).toBe("langfuse")
    expect(call.messages).toEqual([{ role: "user", content: "null" }])
    expect(call.reply).toEqual({ role: "assistant", content: "Literal null received." })
    expect(call.recorded.firstTokenMs).toBe(1250)
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 100,
      completion_tokens: 30,
      cached_input_tokens: 20,
      cost: 0.0012
    })

    const hybrid = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("gen_ai.prompt.0.role", "user"),
        str("gen_ai.prompt.0.content", "Routed via OpenLLMetry"),
        str("gen_ai.completion.0.content", "Handled cleanly")
      ]
    })

    const hybridCall = expectSuccess([hybrid])

    expect(hybridCall.dialect).toBe("openllmetry")
    expect(hybridCall.messages).toEqual([{ role: "user", content: "Routed via OpenLLMetry" }])
    expect(hybridCall.reply).toEqual({ role: "assistant", content: "Handled cleanly" })
  })

  it("handles raw OpenAI usage_details, propagates trace tags, rejects langfuseMedia URLs, and falls back to observation.level ERROR", () => {
    const rawOpenAiUsage = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.model.name", "gpt-4o"),
        str("langfuse.observation.input", JSON.stringify([{ role: "user", content: "Count tokens" }])),
        str("langfuse.observation.output", JSON.stringify({ role: "assistant", content: "Done." })),
        str(
          "langfuse.observation.usage_details",
          JSON.stringify({
            prompt_tokens: 120,
            completion_tokens: 35,
            prompt_tokens_details: { cached_tokens: 80 },
            completion_tokens_details: { reasoning_tokens: 10 }
          })
        ),
        strArr("langfuse.trace.tags", ["env:prod", "sdk"])
      ]
    })

    const usageCall = expectSuccess([rawOpenAiUsage])

    expect(usageCall.recorded.call.usage).toEqual({
      prompt_tokens: 40,
      completion_tokens: 35,
      cached_input_tokens: 80,
      reasoning_tokens: 10
    })
    expect(usageCall.labels).toEqual({ env: "prod", sdk: "" })

    const langfuseMedia = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            {
              role: "user",
              content: [
                { type: "text", text: "What is in this image?" },
                {
                  type: "image_url",
                  image_url: { url: "@@@langfuseMedia:type=image/png|id=abc123|source=bytes@@@" }
                }
              ]
            }
          ])
        )
      ]
    })

    expectDropped(langfuseMedia, "unsupported_content")

    const levelError = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.input", JSON.stringify([{ role: "user", content: "Trigger error" }])),
        str("langfuse.observation.level", "ERROR"),
        str("langfuse.observation.status_message", "Rate limit exceeded")
      ]
    })

    const errorCall = expectSuccess([levelError])

    expect(errorCall.recorded.call.error).toEqual({
      type: "error",
      message: "Rate limit exceeded"
    })
    expect(errorCall.recorded.call.finish_reason).toBeNull()
  })

  it("enriches empty OTel error message from status_message, suppresses firstTokenMs on error without reply, and handles independent input/output usage semantics", () => {
    const startMs = 1_700_000_000_000
    const completionStartIso = new Date(startMs + 300).toISOString()

    const emptyStatusMessageError = makeSpan({
      startTimeUnixNano: BigInt(startMs) * 1_000_000n,
      endTimeUnixNano: BigInt(startMs + 1000) * 1_000_000n,
      status: { code: "error", message: "" },
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.input", JSON.stringify([{ role: "user", content: "Trigger OTel error" }])),
        str("langfuse.observation.status_message", "Upstream timeout"),
        str("langfuse.observation.completion_start_time", completionStartIso),
        int("http.response.status_code", 504n)
      ]
    })

    const errorCall = expectSuccess([emptyStatusMessageError])

    expect(errorCall.recorded.call.error).toEqual({
      type: "error",
      message: "Upstream timeout",
      status_code: 504
    })
    expect(errorCall.recorded.firstTokenMs).toBeUndefined()
    expect("firstTokenMs" in errorCall.recorded).toBe(false)

    const anthropicUsage = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.model.name", "claude-sonnet-4-20250514"),
        str("langfuse.observation.input", JSON.stringify([{ role: "user", content: "Think carefully" }])),
        str("langfuse.observation.output", JSON.stringify({ role: "assistant", content: "Done." })),
        str(
          "langfuse.observation.usage_details",
          JSON.stringify({
            input_tokens: 100,
            cache_creation_input_tokens: 50,
            cache_read_input_tokens: 800,
            output_tokens: 200,
            output_tokens_details: { thinking_tokens: 60 }
          })
        )
      ]
    })

    const anthropicCall = expectSuccess([anthropicUsage])

    expect(anthropicCall.recorded.call.usage).toEqual({
      prompt_tokens: 150,
      completion_tokens: 200,
      cached_input_tokens: 800
    })

    const mixedInputOutput = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.input", JSON.stringify([{ role: "user", content: "Mixed usage" }])),
        str("langfuse.observation.output", JSON.stringify({ role: "assistant", content: "Result." })),
        str(
          "langfuse.observation.usage_details",
          JSON.stringify({
            prompt_tokens: 200,
            prompt_tokens_details: { cached_tokens: 50 },
            output: 40,
            output_reasoning: 15
          })
        )
      ]
    })

    const mixedCall = expectSuccess([mixedInputOutput])

    expect(mixedCall.recorded.call.usage).toEqual({
      prompt_tokens: 150,
      completion_tokens: 55,
      cached_input_tokens: 50,
      reasoning_tokens: 15
    })
  })

  it("normalizes string and uppercase image URLs and rejects bare schemes and Anthropic langfuseMedia image blocks", () => {
    const validImages = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            {
              role: "user",
              content: [
                { type: "text", text: "Compare these" },
                { type: "image_url", image_url: "https://example.com/a.png" },
                { type: "image_url", image_url: { url: "HTTPS://example.com/a.png" } }
              ]
            }
          ])
        ),
        str("langfuse.observation.output", JSON.stringify({ role: "assistant", content: "Identical." }))
      ]
    })

    const imageCall = expectSuccess([validImages])

    expect(imageCall.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Compare these" },
          { type: "image_url", image_url: { url: "https://example.com/a.png" } },
          { type: "image_url", image_url: { url: "https://example.com/a.png" } }
        ]
      }
    ])

    const bareData = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            { role: "user", content: [{ type: "image_url", image_url: { url: "data:" } }] }
          ])
        )
      ]
    })

    expectDropped(bareData, "unsupported_content")

    const bareHttp = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            { role: "user", content: [{ type: "image_url", image_url: "http://" }] }
          ])
        )
      ]
    })

    expectDropped(bareHttp, "unsupported_content")

    const anthropicMediaImage = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            {
              role: "assistant",
              content: [{ type: "thinking", thinking: "Inspecting image" }]
            },
            {
              role: "user",
              content: [
                {
                  type: "image",
                  source: {
                    type: "url",
                    url: "@@@langfuseMedia:type=image/png|id=abc123|source=bytes@@@"
                  }
                }
              ]
            }
          ])
        )
      ]
    })

    expectDropped(anthropicMediaImage, "unsupported_content")
  })

  it("validates and normalizes Anthropic and OpenAI images across system prompts, developer roles, tool results, and single-message inputs", () => {
    const systemTopLevelMedia = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            system: [
              {
                type: "image",
                source: {
                  type: "url",
                  url: "@@@langfuseMedia:type=image/png|id=sys1|source=bytes@@@"
                }
              }
            ],
            messages: [
              { role: "assistant", content: [{ type: "thinking", thinking: "Check" }] },
              { role: "user", content: "Describe" }
            ]
          })
        )
      ]
    })

    expectDropped(systemTopLevelMedia, "unsupported_content")

    const systemRoleMedia = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            {
              role: "developer",
              content: [
                {
                  type: "image",
                  source: {
                    type: "url",
                    url: "@@@langfuseMedia:type=image/png|id=sys2|source=bytes@@@"
                  }
                }
              ]
            },
            { role: "user", content: "Describe" }
          ])
        )
      ]
    })

    expectDropped(systemRoleMedia, "unsupported_content")

    const systemUnsupportedSourceType = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            system: [{ type: "image", source: { type: "file", file_id: "file_123" } }],
            messages: [{ role: "user", content: "Describe" }]
          })
        )
      ]
    })

    expectDropped(systemUnsupportedSourceType, "unsupported_content")

    const systemMissingBase64MediaType = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            system: [{ type: "image", source: { type: "base64", data: "aGVsbG8=" } }],
            messages: [{ role: "user", content: "Describe" }]
          })
        )
      ]
    })

    expectDropped(systemMissingBase64MediaType, "unsupported_content")

    const systemPromptWithStringPrompt = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            system: [
              {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: "" }
              }
            ],
            prompt: "Describe"
          })
        )
      ]
    })

    expectDropped(systemPromptWithStringPrompt, "unsupported_content")

    const systemOnlyUnsupported = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            system: [
              {
                type: "image_url",
                image_url: { url: "@@@langfuseMedia:type=image/png|id=sys3|source=bytes@@@" }
              }
            ]
          })
        )
      ]
    })

    expectDropped(systemOnlyUnsupported, "unsupported_content")

    const singleMessageUnsupportedImage = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            role: "user",
            content: [{ type: "image" }]
          })
        )
      ]
    })

    expectDropped(singleMessageUnsupportedImage, "unsupported_content")

    const singleMessageMalformed = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({ role: "user", content: 123 })
        ),
        str("langfuse.observation.output", "Should not ingest")
      ]
    })

    expectDropped(singleMessageMalformed, "malformed_messages")

    const singleMessageMalformedWithNullPrompt = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({ role: "user", content: 123, prompt: null, system: "Be concise" })
        ),
        str("langfuse.observation.output", "Should not ingest")
      ]
    })

    expectDropped(singleMessageMalformedWithNullPrompt, "malformed_messages")

    const singleMessageUnsupportedWithPrompt = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            role: "user",
            content: [{ type: "image" }],
            prompt: "Should not fall through on unsupported_content"
          })
        )
      ]
    })

    expectDropped(singleMessageUnsupportedWithPrompt, "unsupported_content")

    const roleEnvelopeFallthroughToPrompt = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({ role: "metadata_role", system: "Be brief.", prompt: "Summarize" })
        ),
        str("langfuse.observation.output", "Summary.")
      ]
    })

    const fallthroughCall = expectSuccess([roleEnvelopeFallthroughToPrompt])

    expect(fallthroughCall.messages).toEqual([
      { role: "system", content: "Be brief." },
      { role: "user", content: "Summarize" }
    ])

    const singleMessageWithSystemAndAnthropicImage = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            system: "Inspect image.",
            role: "user",
            content: [
              { type: "text", text: "What is this?" },
              { type: "image", source: { type: "url", url: "https://example.com/vendor.png" } }
            ]
          })
        ),
        str("langfuse.observation.output", "A diagram.")
      ]
    })

    const singleMsgCall = expectSuccess([singleMessageWithSystemAndAnthropicImage])

    expect(singleMsgCall.messages).toEqual([
      { role: "system", content: "Inspect image." },
      {
        role: "user",
        content: [
          { type: "text", text: "What is this?" },
          { type: "image_url", image_url: { url: "https://example.com/vendor.png" } }
        ]
      }
    ])

    const assistantUnsupportedImage = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            {
              role: "assistant",
              content: [
                { type: "thinking", thinking: "Checking" },
                {
                  type: "image",
                  source: {
                    type: "url",
                    url: "@@@langfuseMedia:type=image/png|id=asst1|source=bytes@@@"
                  }
                }
              ]
            },
            { role: "user", content: "Continue" }
          ])
        )
      ]
    })

    expectDropped(assistantUnsupportedImage, "unsupported_content")

    const systemValidImages = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify({
            system: [
              { type: "text", text: "Reference images:" },
              {
                type: "image",
                source: { type: "url", url: "  HTTPS://example.com/ref.png  " }
              },
              {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: " aGVsbG8= " }
              },
              {
                type: "image_url",
                image_url: { url: "HTTPS://example.com/second.png" }
              }
            ],
            messages: [
              { role: "developer", content: "Stay brief." },
              { role: "user", content: "Compare" }
            ]
          })
        ),
        str("langfuse.observation.output", "Matches.")
      ]
    })

    const validSysCall = expectSuccess([systemValidImages])

    expect(validSysCall.messages).toEqual([
      {
        role: "system",
        content: [
          { type: "text", text: "Reference images:" },
          { type: "image_url", image_url: { url: "https://example.com/ref.png" } },
          { type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } },
          { type: "image_url", image_url: { url: "https://example.com/second.png" } }
        ]
      },
      { role: "system", content: "Stay brief." },
      { role: "user", content: "Compare" }
    ])

    const toolResultMixedUnsupported = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "toolu_1",
                  content: [
                    { note: "untyped" },
                    {
                      type: "image",
                      source: {
                        type: "url",
                        url: "@@@langfuseMedia:type=image/png|id=tr1|source=bytes@@@"
                      }
                    }
                  ]
                }
              ]
            }
          ])
        )
      ]
    })

    expectDropped(toolResultMixedUnsupported, "unsupported_content")

    const toolResultOpenAiMedia = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "toolu_2",
                  content: [
                    {
                      type: "image_url",
                      image_url: { url: "@@@langfuseMedia:type=image/png|id=tr2|source=bytes@@@" }
                    }
                  ]
                }
              ]
            }
          ])
        )
      ]
    })

    expectDropped(toolResultOpenAiMedia, "unsupported_content")

    const toolResultContentVariants = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            {
              role: "user",
              content: [
                { type: "tool_result", tool_use_id: "toolu_null", content: null },
                { type: "tool_result", tool_use_id: "toolu_undef" },
                { type: "tool_result", tool_use_id: "toolu_obj", content: { ok: true } },
                {
                  type: "tool_result",
                  tool_use_id: "toolu_arr",
                  content: [
                    { type: "text", text: "Screenshot:" },
                    { type: "image", source: { type: "url", url: "https://example.com/shot.png" } }
                  ]
                }
              ]
            }
          ])
        ),
        str("langfuse.observation.output", "Done")
      ]
    })

    const toolResultCall = expectSuccess([toolResultContentVariants])

    expect(toolResultCall.messages).toEqual([
      { role: "tool", tool_call_id: "toolu_null", content: "" },
      { role: "tool", tool_call_id: "toolu_undef", content: "" },
      { role: "tool", tool_call_id: "toolu_obj", content: "{\"ok\":true}" },
      {
        role: "tool",
        tool_call_id: "toolu_arr",
        content: [
          { type: "text", text: "Screenshot:" },
          { type: "image_url", image_url: { url: "https://example.com/shot.png" } }
        ]
      }
    ])
  })

  it("normalizes omitted/null vendor tool call fields, custom tool calls, tool_call_id nulls, and lenient fallback replies while rejecting malformed tool calls", () => {
    const omittedFields = makeSpan({
      attributes: [
        str("langfuse.observation.type", "generation"),
        str(
          "langfuse.observation.input",
          JSON.stringify([
            { role: "user", content: "Ping and check status", tool_call_id: null },
            {
              role: "assistant",
              content: null,
              tool_call_id: null,
              tool_calls: [
                { type: "function", function: { name: "ping" } },
                { id: null, type: null, function: { name: "status", arguments: null } },
                { id: "call_empty", function: { name: "health", arguments: "   " } },
                {
                  id: "call_custom",
                  type: "custom",
                  function: null,
                  custom: { name: "sql", input: { query: "SELECT 1" } }
                },
                {
                  type: null,
                  custom: { name: "shell" }
                }
              ]
            },
            { role: "tool", tool_call_id: "call_empty", content: "ok" }
          ])
        ),
        str(
          "langfuse.observation.output",
          JSON.stringify({
            role: "assistant",
            content: null,
            tool_calls: [
              { function: { name: "finish" } },
              null,
              { id: 123, function: { name: "ignored_bad_id" } }
            ]
          })
        )
      ]
    })

    const call = expectSuccess([omittedFields])

    expect(call.messages).toEqual([
      { role: "user", content: "Ping and check status" },
      {
        role: "assistant",
        tool_calls: [
          { id: "", type: "function", name: "ping", arguments: "{}" },
          { id: "", type: "function", name: "status", arguments: "{}" },
          { id: "call_empty", type: "function", name: "health", arguments: "{}" },
          { id: "call_custom", type: "custom", name: "sql", arguments: "{\"query\":\"SELECT 1\"}" },
          { id: "", type: "custom", name: "shell", arguments: "{}" }
        ]
      },
      { role: "tool", tool_call_id: "call_empty", name: "health", content: "ok" }
    ])
    expect(call.reply).toEqual({
      role: "assistant",
      tool_calls: [{ id: "", type: "function", name: "finish", arguments: "{}" }]
    })
    expect(call.recorded.call.finish_reason).toBe("tool_calls")

    const malformedCases = [
      [{ id: "call_bad", function: { name: "run", arguments: 123 } }],
      [{}],
      [{ id: "call_missing_fn", type: "function" }],
      [{ id: "call_missing_custom", type: "custom" }],
      [{ id: "call_bogus", type: "bogus", function: { name: "ping" } }],
      [{ id: "call_empty_name", function: { name: "   " } }]
    ]

    for (const toolCalls of malformedCases) {
      const span = makeSpan({
        attributes: [
          str("langfuse.observation.type", "generation"),
          str(
            "langfuse.observation.input",
            JSON.stringify([
              { role: "user", content: "Run" },
              { role: "assistant", tool_calls: toolCalls }
            ])
          )
        ]
      })

      expectDropped(span, "malformed_messages")
    }
  })
})

describe("Braintrust span adapter", () => {
  it("extracts LLM span with cache subtraction, reasoning tokens, TTFT in ms, metadata tools, and sampling", () => {
    const span = makeSpan({
      attributes: [
        str("braintrust.span_attributes.type", "llm"),
        str(
          "braintrust.input_json",
          JSON.stringify([
            { role: "system", content: "You are an engineer." },
            { role: "user", content: "Explain caching." }
          ])
        ),
        str(
          "braintrust.output_json",
          JSON.stringify([
            {
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: "Caching stores results for reuse." }
            }
          ])
        ),
        str(
          "braintrust.metadata",
          JSON.stringify({
            model: "o3-mini",
            temperature: 0.4,
            max_tokens: 1024,
            top_p: 0.95,
            stop: ["END"],
            response_format: { type: "json_object" },
            tool_choice: "auto",
            tools: [
              {
                type: "function",
                function: {
                  name: "lookup_doc",
                  description: "Find docs",
                  parameters: { type: "object" }
                }
              }
            ]
          })
        ),
        str(
          "braintrust.metrics",
          JSON.stringify({
            prompt_tokens: 1000,
            prompt_cached_tokens: 700,
            completion_tokens: 200,
            completion_reasoning_tokens: 80,
            estimated_cost: 0.0042,
            time_to_first_token: 0.35
          })
        )
      ]
    })

    const call = expectSuccess([span])

    expect(call.dialect).toBe("braintrust")
    expect(call.recorded.call.endpoint).toBe("otlp")
    expect(call.model).toBe("o3-mini")
    expect(call.messages).toEqual([
      { role: "system", content: "You are an engineer." },
      { role: "user", content: "Explain caching." }
    ])
    expect(call.reply).toEqual({
      role: "assistant",
      content: "Caching stores results for reuse."
    })
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools).toHaveLength(1)
    expect(call.tools[0]?.name).toBe("lookup_doc")
    expect(call.recorded.call.finish_reason).toBe("stop")
    expect(call.recorded.call.sampling).toEqual({
      temperature: 0.4,
      max_tokens: 1024,
      top_p: 0.95,
      stop: ["END"],
      response_format: { type: "json_object" },
      tool_choice: "auto"
    })
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 300,
      completion_tokens: 200,
      cached_input_tokens: 700,
      reasoning_tokens: 80,
      cost: 0.0042
    })
    expect(call.recorded.firstTokenMs).toBe(350)
  })

  it("supports JSON span_attributes, flat metadata/metrics attributes, and Anthropic payloads", () => {
    const span = makeSpan({
      attributes: [
        str("braintrust.span_attributes", JSON.stringify({ type: "llm", name: "anthropic.messages" })),
        str(
          "braintrust.input_json",
          JSON.stringify({
            system: "Act as a tutor.",
            messages: [
              { role: "user", content: "Solve 2+2" }
            ],
            tools: []
          })
        ),
        str(
          "braintrust.output_json",
          JSON.stringify({
            type: "message",
            stop_reason: "max_tokens",
            content: [{ type: "text", text: "2+2 = 4" }]
          })
        ),
        str("braintrust.metadata.model", "claude-3-7-sonnet-20250219"),
        dbl("braintrust.metadata.temperature", 0.1),
        int("braintrust.metrics.prompt_tokens", 500n),
        int("braintrust.metrics.prompt_cached_tokens", 200n),
        int("braintrust.metrics.completion_tokens", 60n),
        dbl("braintrust.metrics.time_to_first_token", 1.2)
      ]
    })

    const call = expectSuccess([span])

    expect(call.dialect).toBe("braintrust")
    expect(call.model).toBe("claude-3-7-sonnet-20250219")
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools).toEqual([])
    expect(call.messages).toEqual([
      { role: "system", content: "Act as a tutor." },
      { role: "user", content: "Solve 2+2" }
    ])
    expect(call.reply).toEqual({ role: "assistant", content: "2+2 = 4" })
    expect(call.recorded.call.finish_reason).toBe("length")
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 300,
      completion_tokens: 60,
      cached_input_tokens: 200
    })
    expect(call.recorded.firstTokenMs).toBe(1200)
  })

  it("matches input_json fallback, classifies non-llm span_attributes as not_llm_span, and rejects missing content", () => {
    const fallback = makeSpan({
      attributes: [
        str("braintrust.input_json", JSON.stringify("Hello Braintrust")),
        str("braintrust.output_json", JSON.stringify("Hello back"))
      ]
    })

    const call = expectSuccess([fallback])

    expect(call.dialect).toBe("braintrust")
    expect(call.messages).toEqual([{ role: "user", content: "Hello Braintrust" }])
    expect(call.reply).toEqual({ role: "assistant", content: "Hello back" })
    expect(call.toolsCaptured).toBe(false)

    const toolSpan = makeSpan({
      attributes: [
        str("braintrust.span_attributes", JSON.stringify({ type: "tool" })),
        str("gen_ai.request.model", "gpt-4o"),
        str("braintrust.input_json", JSON.stringify({ q: "test" })),
        str("braintrust.output_json", JSON.stringify({ ok: true }))
      ]
    })

    expectDropped(toolSpan, "not_llm_span")

    const flatToolSpan = makeSpan({
      attributes: [
        str("braintrust.span_attributes.type", "task"),
        str("gen_ai.request.model", "gpt-4o")
      ]
    })

    expectDropped(flatToolSpan, "not_llm_span")

    const emptyLlm = makeSpan({
      attributes: [str("braintrust.span_attributes.type", "llm")]
    })

    expectDropped(emptyLlm, "missing_content")
  })

  it("preserves valid nested metadata/metrics when flat attrs are invalid, merges nested and flat metrics, and harvests flat vs nested session/user", () => {
    const mergedSpan = makeSpan({
      attributes: [
        str("braintrust.span_attributes.type", "llm"),
        str("braintrust.input_json", JSON.stringify([{ role: "user", content: "Hi" }])),
        str("braintrust.output_json", JSON.stringify({ role: "assistant", content: "Hello" })),
        str(
          "braintrust.metadata",
          JSON.stringify({
            model: "gpt-4o",
            temperature: 0.4,
            top_p: 0.85,
            session_id: "nested_bt_session",
            user_id: "nested_bt_user"
          })
        ),
        str("braintrust.metadata.temperature", "not-a-num"),
        str("braintrust.metadata.session_id", "flat_bt_session"),
        str("braintrust.metadata.user_id", "flat_bt_user"),
        str(
          "braintrust.metrics",
          JSON.stringify({
            prompt_tokens: 500,
            prompt_cached_tokens: 100,
            estimated_cost: 0.0025
          })
        ),
        str("braintrust.metrics.prompt_tokens", "bad-number"),
        int("braintrust.metrics.completion_tokens", 75n),
        dbl("braintrust.metrics.ttft", 0.45)
      ]
    })

    const mergedCall = expectSuccess([mergedSpan])

    expect(mergedCall.dialect).toBe("braintrust")
    expect(mergedCall.model).toBe("gpt-4o")
    expect(mergedCall.recorded.call.sampling).toEqual({ temperature: 0.4, top_p: 0.85 })
    expect(mergedCall.recorded.call.usage).toEqual({
      prompt_tokens: 400,
      completion_tokens: 75,
      cached_input_tokens: 100,
      cost: 0.0025
    })
    expect(mergedCall.recorded.firstTokenMs).toBe(450)
    expect(mergedCall.session).toBe("flat_bt_session")
    expect(mergedCall.endUser).toBe("flat_bt_user")

    const nestedOnlySpan = makeSpan({
      attributes: [
        str("braintrust.span_attributes.type", "llm"),
        str("braintrust.input_json", JSON.stringify([{ role: "user", content: "Nested" }])),
        str("braintrust.output_json", JSON.stringify({ role: "assistant", content: "Reply" })),
        str(
          "braintrust.metadata",
          JSON.stringify({
            session_id: "only_nested_session",
            user_id: "only_nested_user"
          })
        )
      ]
    })

    const nestedCall = expectSuccess([nestedOnlySpan])

    expect(nestedCall.session).toBe("only_nested_session")
    expect(nestedCall.endUser).toBe("only_nested_user")

    const nullOutputSpan = makeSpan({
      attributes: [
        str("braintrust.span_attributes.type", "llm"),
        str("braintrust.input_json", JSON.stringify([{ role: "user", content: "Fail cleanly" }])),
        str("braintrust.output_json", "null")
      ]
    })

    const nullOutputCall = expectSuccess([nullOutputSpan])

    expect(nullOutputCall.messages).toEqual([{ role: "user", content: "Fail cleanly" }])
    expect(nullOutputCall.reply).toBeUndefined()
  })

  it("propagates root task metadata and tags to child LLM span and omits firstTokenMs on errored spans without reply", () => {
    const rootTask = makeSpan({
      spanId: "aaaaaaaaaaaaaaaa",
      attributes: [
        str("braintrust.span_attributes", JSON.stringify({ type: "task" })),
        str(
          "braintrust.metadata",
          JSON.stringify({
            session_id: "bt_root_session",
            user_id: "bt_root_user"
          })
        ),
        strArr("braintrust.tags", ["env:prod"])
      ]
    })

    const childLlm = makeSpan({
      spanId: "bbbbbbbbbbbbbbbb",
      parentSpanId: "aaaaaaaaaaaaaaaa",
      attributes: [
        str("braintrust.span_attributes", JSON.stringify({ type: "llm" })),
        str("braintrust.input_json", JSON.stringify([{ role: "user", content: "Hello from child" }])),
        str("braintrust.output_json", JSON.stringify({ role: "assistant", content: "Hi!" }))
      ]
    })

    const propagated = expectSuccess([rootTask, childLlm])

    expect(propagated.session).toBe("bt_root_session")
    expect(propagated.endUser).toBe("bt_root_user")
    expect(propagated.labels).toEqual({ env: "prod" })

    const erroredNoReply = makeSpan({
      status: { code: "error", message: "HTTP 429" },
      attributes: [
        str("braintrust.span_attributes.type", "llm"),
        str("braintrust.input_json", JSON.stringify([{ role: "user", content: "Rate limited" }])),
        dbl("braintrust.metrics.time_to_first_token", 0.25)
      ]
    })

    const errorCall = expectSuccess([erroredNoReply])

    expect(errorCall.reply).toBeUndefined()
    expect(errorCall.recorded.call.error).toEqual({ type: "error", message: "HTTP 429" })
    expect(errorCall.recorded.firstTokenMs).toBeUndefined()
    expect("firstTokenMs" in errorCall.recorded).toBe(false)
  })

  it("normalizes string and uppercase image URLs and rejects bare schemes and Anthropic media image blocks", () => {
    const validImages = makeSpan({
      attributes: [
        str("braintrust.span_attributes.type", "llm"),
        str(
          "braintrust.input_json",
          JSON.stringify([
            {
              role: "user",
              content: [
                { type: "image_url", image_url: "https://example.com/a.png" },
                { type: "image_url", image_url: "HTTPS://example.com/a.png" }
              ]
            }
          ])
        ),
        str("braintrust.output_json", JSON.stringify({ role: "assistant", content: "Looks good." }))
      ]
    })

    const imageCall = expectSuccess([validImages])

    expect(imageCall.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: "https://example.com/a.png" } },
          { type: "image_url", image_url: { url: "https://example.com/a.png" } }
        ]
      }
    ])

    const bareData = makeSpan({
      attributes: [
        str("braintrust.span_attributes.type", "llm"),
        str(
          "braintrust.input_json",
          JSON.stringify([
            { role: "user", content: [{ type: "image_url", image_url: "data:" }] }
          ])
        )
      ]
    })

    expectDropped(bareData, "unsupported_content")

    const bareHttp = makeSpan({
      attributes: [
        str("braintrust.span_attributes.type", "llm"),
        str(
          "braintrust.input_json",
          JSON.stringify([
            { role: "user", content: [{ type: "image_url", image_url: { url: "http://" } }] }
          ])
        )
      ]
    })

    expectDropped(bareHttp, "unsupported_content")

    const anthropicMediaImage = makeSpan({
      attributes: [
        str("braintrust.span_attributes.type", "llm"),
        str(
          "braintrust.input_json",
          JSON.stringify([
            {
              role: "assistant",
              content: [{ type: "thinking", thinking: "Inspecting image" }]
            },
            {
              role: "user",
              content: [
                {
                  type: "image",
                  source: {
                    type: "url",
                    url: "@@@langfuseMedia:type=image/png|id=abc123|source=bytes@@@"
                  }
                }
              ]
            }
          ])
        )
      ]
    })

    expectDropped(anthropicMediaImage, "unsupported_content")
  })
})

describe("OpenLLMetry span adapter", () => {
  it("extracts flat indexed prompts, completions, tool calls, indexed functions, usage, sampling, and session", () => {
    const span = makeSpan({
      attributes: [
        str("traceloop.span.kind", "llm"),
        str("gen_ai.request.model", "gpt-4o"),
        str("gen_ai.response.model", "gpt-4o-2024-11-20"),
        str("gen_ai.prompt.0.role", "system"),
        str("gen_ai.prompt.0.content", "You are helpful."),
        str("gen_ai.prompt.1.role", "user"),
        str("gen_ai.prompt.1.content", "Weather in Paris?"),
        str("gen_ai.prompt.2.role", "assistant"),
        str("gen_ai.prompt.2.tool_calls.0.id", "call_paris"),
        str("gen_ai.prompt.2.tool_calls.0.name", "get_weather"),
        str("gen_ai.prompt.2.tool_calls.0.arguments", "{\"city\":\"Paris\"}"),
        str("gen_ai.prompt.10.role", "tool"),
        str("gen_ai.prompt.10.tool_call_id", "call_paris"),
        str("gen_ai.prompt.10.content", "{\"temp_c\":20}"),
        str("gen_ai.completion.0.role", "assistant"),
        str("gen_ai.completion.0.content", "It is 20C in Paris."),
        str("gen_ai.completion.0.finish_reason", "stop"),
        str("llm.request.functions.0.name", "get_weather"),
        str("llm.request.functions.0.description", "Get current weather"),
        str(
          "llm.request.functions.0.parameters",
          JSON.stringify({ type: "object", properties: { city: { type: "string" } } })
        ),
        int("gen_ai.usage.input_tokens", 250n),
        int("gen_ai.usage.cache_read.input_tokens", 100n),
        int("gen_ai.usage.output_tokens", 80n),
        int("gen_ai.usage.reasoning.output_tokens", 20n),
        dbl("gen_ai.usage.cost_usd", 0.0019),
        dbl("gen_ai.request.temperature", 0.3),
        dbl("gen_ai.request.top_p", 0.9),
        int("gen_ai.request.top_k", 40n),
        int("gen_ai.request.max_tokens", 256n),
        strArr("gen_ai.request.stop_sequences", ["STOP"]),
        int("gen_ai.request.seed", 7n),
        str("traceloop.association.properties.session_id", "tl_session_987654")
      ]
    })

    const call = expectSuccess([span])

    expect(call.dialect).toBe("openllmetry")
    expect(call.recorded.call.endpoint).toBe("otlp")
    expect(call.model).toBe("gpt-4o-2024-11-20")
    expect(call.messages).toEqual([
      { role: "system", content: "You are helpful." },
      { role: "user", content: "Weather in Paris?" },
      {
        role: "assistant",
        tool_calls: [
          {
            id: "call_paris",
            type: "function",
            name: "get_weather",
            arguments: "{\"city\":\"Paris\"}"
          }
        ]
      },
      {
        role: "tool",
        tool_call_id: "call_paris",
        name: "get_weather",
        content: "{\"temp_c\":20}"
      }
    ])
    expect(call.reply).toEqual({
      role: "assistant",
      content: "It is 20C in Paris."
    })
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools).toHaveLength(1)
    expect(call.tools[0]?.name).toBe("get_weather")
    expect(call.recorded.call.finish_reason).toBe("stop")
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 150,
      completion_tokens: 80,
      cached_input_tokens: 100,
      reasoning_tokens: 20,
      cost: 0.0019
    })
    expect(call.recorded.call.sampling).toEqual({
      temperature: 0.3,
      top_p: 0.9,
      top_k: 40,
      max_tokens: 256,
      stop: ["STOP"],
      seed: 7
    })
    expect(call.session).toBe("tl_session_987654")
  })

  it("extracts OTel deprecated span events including tool messages and gen_ai.choice", () => {
    const span = makeSpan({
      attributes: [
        str("gen_ai.request.model", "gpt-4o-mini"),
        str(
          "gen_ai.tool.definitions",
          JSON.stringify([{
            type: "function",
            function: { name: "search", description: "Search web", parameters: {} }
          }])
        )
      ],
      events: [
        { name: "gen_ai.system.message", attributes: [str("content", "Be brief.")] },
        { name: "gen_ai.user.message", attributes: [str("content", "Find docs for Effect.")] },
        {
          name: "gen_ai.assistant.message",
          attributes: [
            str(
              "tool_calls",
              JSON.stringify([
                { id: "call_s1", type: "function", function: { name: "search", arguments: { q: "Effect" } } }
              ])
            )
          ]
        },
        {
          name: "gen_ai.tool.message",
          attributes: [str("id", "call_s1"), str("content", "effect.website")]
        },
        {
          name: "gen_ai.choice",
          attributes: [
            int("index", 0n),
            str("finish_reason", "stop"),
            kvList("message", [
              str("role", "assistant"),
              str("content", "See effect.website.")
            ])
          ]
        }
      ]
    })

    const call = expectSuccess([span])

    expect(call.dialect).toBe("openllmetry")
    expect(call.model).toBe("gpt-4o-mini")
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools[0]?.name).toBe("search")
    expect(call.messages).toEqual([
      { role: "system", content: "Be brief." },
      { role: "user", content: "Find docs for Effect." },
      {
        role: "assistant",
        tool_calls: [{ id: "call_s1", type: "function", name: "search", arguments: "{\"q\":\"Effect\"}" }]
      },
      { role: "tool", tool_call_id: "call_s1", name: "search", content: "effect.website" }
    ])
    expect(call.reply).toEqual({ role: "assistant", content: "See effect.website." })
    expect(call.recorded.call.finish_reason).toBe("stop")
  })

  it("extracts LangSmith OTel flat gen_ai.prompt / gen_ai.completion with Anthropic shape and session", () => {
    const span = makeSpan({
      attributes: [
        str("langsmith.span.kind", "llm"),
        str("langsmith.metadata.ls_model_name", "claude-sonnet-4-20250514"),
        str("langsmith.trace.session_id", "ls_session_abc123"),
        str(
          "gen_ai.prompt",
          JSON.stringify({
            system: "Use tools carefully.",
            messages: [{ role: "user", content: "Run check" }],
            tools: [{ name: "run_check", description: "Runs check", input_schema: { type: "object" } }]
          })
        ),
        str(
          "gen_ai.completion",
          JSON.stringify({
            type: "message",
            stop_reason: "tool_use",
            content: [
              { type: "tool_use", id: "toolu_9", name: "run_check", input: { target: "core" } }
            ]
          })
        ),
        int("gen_ai.usage.prompt_tokens", 120n),
        int("gen_ai.usage.cache_read_input_tokens", 40n),
        int("gen_ai.usage.completion_tokens", 30n)
      ]
    })

    const call = expectSuccess([span])

    expect(call.dialect).toBe("openllmetry")
    expect(call.model).toBe("claude-sonnet-4-20250514")
    expect(call.session).toBe("ls_session_abc123")
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools[0]?.name).toBe("run_check")
    expect(call.messages).toEqual([
      { role: "system", content: "Use tools carefully." },
      { role: "user", content: "Run check" }
    ])
    expect(call.reply).toEqual({
      role: "assistant",
      tool_calls: [{ id: "toolu_9", type: "function", name: "run_check", arguments: "{\"target\": \"core\"}" }]
    })
    expect(call.recorded.call.finish_reason).toBe("tool_calls")
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 80,
      completion_tokens: 30,
      cached_input_tokens: 40
    })
  })

  it("prioritizes indexed attributes over events and flat attributes, rejects malformed tool args and empty spans", () => {
    const prioritySpan = makeSpan({
      attributes: [
        str("gen_ai.prompt.0.role", "user"),
        str("gen_ai.prompt.0.content", "from indexed"),
        str("gen_ai.completion.0.content", "indexed reply"),
        str("gen_ai.prompt", "from flat"),
        str("gen_ai.completion", "flat reply")
      ],
      events: [
        { name: "gen_ai.user.message", attributes: [str("content", "from event")] }
      ]
    })

    const call = expectSuccess([prioritySpan])

    expect(call.messages).toEqual([{ role: "user", content: "from indexed" }])
    expect(call.reply).toEqual({ role: "assistant", content: "indexed reply" })

    const badArgs = makeSpan({
      attributes: [
        str("gen_ai.prompt.0.role", "user"),
        str("gen_ai.prompt.0.content", "hi"),
        str("gen_ai.completion.0.tool_calls.0.name", "bad_tool"),
        int("gen_ai.completion.0.tool_calls.0.arguments", 123n)
      ]
    })

    expectDropped(badArgs, "malformed_tool_arguments")

    const emptyLlm = makeSpan({
      attributes: [str("traceloop.span.kind", "llm")]
    })

    expectDropped(emptyLlm, "missing_content")

    const nonLlm = makeSpan({
      attributes: [
        str("langsmith.span.kind", "chain"),
        str("gen_ai.request.model", "gpt-4o")
      ]
    })

    expectDropped(nonLlm, "not_llm_span")

    const nonLlmTraceloop = makeSpan({
      attributes: [
        str("traceloop.span.kind", "workflow"),
        str("gen_ai.request.model", "gpt-4o")
      ]
    })

    expectDropped(nonLlmTraceloop, "not_llm_span")
  })

  it("ignores non-indexed gen_ai.prompt.* metadata and supports { system, prompt } with whitespace finish_reasons", () => {
    const withPromptMeta = makeSpan({
      attributes: [
        str("gen_ai.prompt.id", "prompt_v2"),
        str("gen_ai.prompt", JSON.stringify({ system: "Be concise.", prompt: "Hello!" })),
        str("gen_ai.completion", "Hi there."),
        strArr("gen_ai.response.finish_reasons", ["   "])
      ]
    })

    const call = expectSuccess([withPromptMeta])

    expect(call.dialect).toBe("openllmetry")
    expect(call.messages).toEqual([
      { role: "system", content: "Be concise." },
      { role: "user", content: "Hello!" }
    ])
    expect(call.reply).toEqual({ role: "assistant", content: "Hi there." })
    expect(call.recorded.call.finish_reason).toBe("stop")
  })

  it("rejects non-LLM traceloop/langsmith span kinds even when gen_ai.prompt/completion attributes are present", () => {
    const workflowWithPrompts = makeSpan({
      attributes: [
        str("traceloop.span.kind", "workflow"),
        str("gen_ai.request.model", "gpt-4o"),
        str("gen_ai.prompt.0.role", "user"),
        str("gen_ai.prompt.0.content", "workflow input"),
        str("gen_ai.completion.0.content", "workflow output")
      ]
    })

    expectDropped(workflowWithPrompts, "not_llm_span")

    const chainWithPrompts = makeSpan({
      attributes: [
        str("langsmith.span.kind", "chain"),
        str("gen_ai.prompt", "chain input"),
        str("gen_ai.completion", "chain output")
      ]
    })

    expectDropped(chainWithPrompts, "not_llm_span")
  })

  it("populates presence_penalty and frequency_penalty in sampling and keeps toolsCaptured false for invalid function buckets", () => {
    const span = makeSpan({
      attributes: [
        str("gen_ai.prompt.0.role", "user"),
        str("gen_ai.prompt.0.content", "Write a poem."),
        str("gen_ai.completion.0.content", "Roses are red."),
        dbl("gen_ai.request.presence_penalty", 0.5),
        dbl("gen_ai.request.frequency_penalty", 0.25),
        str("llm.request.functions.0.description", "Missing tool name")
      ]
    })

    const call = expectSuccess([span])

    expect(call.recorded.call.sampling).toEqual({
      presence_penalty: 0.5,
      frequency_penalty: 0.25
    })
    expect(call.toolsCaptured).toBe(false)
    expect(call.tools).toEqual([])
  })

  it("falls back to event or flat reply while keeping indexed completion finish_reason", () => {
    const fallbackToChoice = makeSpan({
      attributes: [
        str("gen_ai.prompt.0.role", "user"),
        str("gen_ai.prompt.0.content", "Summarize"),
        str("gen_ai.completion.0.finish_reason", "length")
      ],
      events: [
        {
          name: "gen_ai.choice",
          attributes: [
            int("index", 0n),
            kvList("message", [str("content", "Summary from choice")])
          ]
        }
      ]
    })

    const choiceCall = expectSuccess([fallbackToChoice])

    expect(choiceCall.reply).toEqual({ role: "assistant", content: "Summary from choice" })
    expect(choiceCall.recorded.call.finish_reason).toBe("length")

    const fallbackToAssistantEvent = makeSpan({
      attributes: [
        str("gen_ai.prompt.0.role", "user"),
        str("gen_ai.prompt.0.content", "Summarize"),
        str("gen_ai.completion.0.finish_reason", "stop")
      ],
      events: [
        {
          name: "gen_ai.assistant.message",
          attributes: [str("content", "Summary from assistant event")]
        }
      ]
    })

    const assistantEventCall = expectSuccess([fallbackToAssistantEvent])

    expect(assistantEventCall.reply).toEqual({ role: "assistant", content: "Summary from assistant event" })
    expect(assistantEventCall.recorded.call.finish_reason).toBe("stop")

    const fallbackToFlat = makeSpan({
      attributes: [
        str("gen_ai.prompt.0.role", "user"),
        str("gen_ai.prompt.0.content", "Summarize"),
        str("gen_ai.completion.0.finish_reason", "length"),
        str("gen_ai.completion", "Summary from flat")
      ]
    })

    const flatCall = expectSuccess([fallbackToFlat])

    expect(flatCall.reply).toEqual({ role: "assistant", content: "Summary from flat" })
    expect(flatCall.recorded.call.finish_reason).toBe("length")
  })

  it("rejects unknown indexed prompt roles and skips metadata-only prompt buckets", () => {
    const unknownRole = makeSpan({
      attributes: [
        str("gen_ai.prompt.0.role", "narrator"),
        str("gen_ai.prompt.0.content", "Once upon a time"),
        str("gen_ai.completion.0.content", "The end.")
      ]
    })

    expectDropped(unknownRole, "malformed_messages")

    const metadataBucket = makeSpan({
      attributes: [
        int("gen_ai.prompt.0.tokens", 12n),
        str("gen_ai.prompt.1.role", "user"),
        str("gen_ai.prompt.1.content", "Actual user prompt"),
        str("gen_ai.completion.0.content", "Actual reply")
      ]
    })

    const call = expectSuccess([metadataBucket])

    expect(call.messages).toEqual([{ role: "user", content: "Actual user prompt" }])
    expect(call.reply).toEqual({ role: "assistant", content: "Actual reply" })
  })

  it("preserves assistant typed blocks, toolCalls, reasoning, skips empty tool args fallback, and ignores negative choice index", () => {
    const indexedTyped = makeSpan({
      attributes: [
        str("gen_ai.prompt.0.role", "user"),
        str("gen_ai.prompt.0.content", "Check Tokyo weather"),
        str(
          "gen_ai.completion.0.content",
          JSON.stringify([
            { type: "thinking", thinking: "Need to look up Tokyo" },
            { type: "text", text: "Checking Tokyo weather." }
          ])
        ),
        str("gen_ai.completion.0.tool_calls.0.id", "   "),
        str("gen_ai.completion.0.tool_calls.0.function.name", "get_weather"),
        str("gen_ai.completion.0.tool_calls.0.function.arguments", ""),
        str("gen_ai.completion.0.tool_calls.0.arguments", "{\"city\":\"Tokyo\"}")
      ]
    })

    const indexedCall = expectSuccess([indexedTyped])

    expect(indexedCall.reply).toEqual({
      role: "assistant",
      content: "Checking Tokyo weather.",
      reasoning_content: "Need to look up Tokyo",
      provider_state: [{ type: "thinking", thinking: "Need to look up Tokyo" }],
      tool_calls: [
        {
          id: "call_0",
          type: "function",
          name: "get_weather",
          arguments: "{\"city\":\"Tokyo\"}"
        }
      ]
    })

    const eventTypedAndNegIndex = makeSpan({
      attributes: [str("gen_ai.request.model", "claude-sonnet-4-20250514")],
      events: [
        { name: "gen_ai.user.message", attributes: [str("content", "Step 1")] },
        {
          name: "gen_ai.assistant.message",
          attributes: [
            str(
              "content",
              JSON.stringify([
                { type: "thinking", thinking: "Prior reasoning" },
                { type: "text", text: "Calling tool" }
              ])
            ),
            str(
              "tool_calls",
              JSON.stringify([
                {
                  id: "call_ev_1",
                  type: "function",
                  function: { name: "lookup", arguments: null },
                  arguments: { q: "effect" }
                }
              ])
            )
          ]
        },
        {
          name: "gen_ai.tool.message",
          attributes: [str("id", "call_ev_1"), str("content", "found")]
        },
        {
          name: "gen_ai.choice",
          attributes: [
            int("index", -1n),
            str("finish_reason", "stop"),
            kvList("message", [str("content", "Negative index must be ignored")])
          ]
        },
        {
          name: "gen_ai.choice",
          attributes: [
            int("index", 0n),
            str("finish_reason", "stop"),
            kvList("message", [
              str("content", "Valid index zero reply"),
              str("reasoning", "Final thought")
            ])
          ]
        }
      ]
    })

    const eventCall = expectSuccess([eventTypedAndNegIndex])

    expect(eventCall.messages).toEqual([
      { role: "user", content: "Step 1" },
      {
        role: "assistant",
        content: "Calling tool",
        reasoning_content: "Prior reasoning",
        provider_state: [{ type: "thinking", thinking: "Prior reasoning" }],
        tool_calls: [{ id: "call_ev_1", type: "function", name: "lookup", arguments: "{\"q\":\"effect\"}" }]
      },
      { role: "tool", tool_call_id: "call_ev_1", name: "lookup", content: "found" }
    ])
    expect(eventCall.reply).toEqual({
      role: "assistant",
      content: "Valid index zero reply",
      reasoning_content: "Final thought"
    })
  })

  it("extracts LangSmith metadata session priority, ls_* and prompt sampling, and usage_metadata token breakdown", () => {
    const langsmithSpan = makeSpan({
      attributes: [
        str("langsmith.span.kind", "llm"),
        str("langsmith.metadata.ls_model_name", "gpt-4o"),
        str("langsmith.trace.session_id", "project-uuid-should-lose"),
        str("langsmith.metadata.session_id", "ls_meta_session_42"),
        str("langsmith.metadata.user_id", "ls_user_7"),
        dbl("langsmith.metadata.ls_temperature", 0.2),
        int("langsmith.metadata.ls_max_tokens", 512n),
        dbl("langsmith.metadata.ls_top_p", 0.85),
        strArr("langsmith.metadata.ls_stop", ["DONE"]),
        str(
          "gen_ai.prompt",
          JSON.stringify({
            messages: [{ role: "user", content: "Compute breakdown" }],
            temperature: 0.9,
            seed: 42
          })
        ),
        str("gen_ai.completion", JSON.stringify({ role: "assistant", content: "Computed." })),
        int("gen_ai.usage.input_tokens", 120n),
        int("gen_ai.usage.output_tokens", 35n),
        str(
          "langsmith.metadata.usage_metadata",
          JSON.stringify({
            input_tokens: 120,
            output_tokens: 35,
            total_tokens: 155,
            input_token_details: { cache_read: 80 },
            output_token_details: { reasoning: 10 }
          })
        )
      ]
    })

    const call = expectSuccess([langsmithSpan])

    expect(call.session).toBe("ls_meta_session_42")
    expect(call.endUser).toBe("ls_user_7")
    expect(call.recorded.call.sampling).toEqual({
      temperature: 0.2,
      max_tokens: 512,
      top_p: 0.85,
      stop: ["DONE"],
      seed: 42
    })
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 40,
      completion_tokens: 35,
      cached_input_tokens: 80,
      reasoning_tokens: 10
    })

    const promptAndCompletionFallback = makeSpan({
      attributes: [
        str("langsmith.span.kind", "llm"),
        str("langsmith.metadata.ls_model_name", "gpt-4o-mini"),
        str(
          "gen_ai.prompt",
          JSON.stringify({
            messages: [{ role: "user", content: "Fallback test" }],
            temperature: 0.6,
            max_tokens: 128,
            top_p: 0.9,
            stop: ["HALT"]
          })
        ),
        str(
          "gen_ai.completion",
          JSON.stringify({
            role: "assistant",
            content: "Fallback reply",
            usage_metadata: {
              input_tokens: 200,
              output_tokens: 50,
              input_token_details: { cache_read: 150 },
              output_token_details: { reasoning: 15 }
            }
          })
        )
      ]
    })

    const fallbackCall = expectSuccess([promptAndCompletionFallback])

    expect(fallbackCall.recorded.call.sampling).toEqual({
      temperature: 0.6,
      max_tokens: 128,
      top_p: 0.9,
      stop: ["HALT"]
    })
    expect(fallbackCall.recorded.call.usage).toEqual({
      prompt_tokens: 50,
      completion_tokens: 50,
      cached_input_tokens: 150,
      reasoning_tokens: 15
    })
  })
})
