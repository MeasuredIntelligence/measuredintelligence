import { describe, expect, it } from "@effect/vitest"
import { Ingest, Otlp } from "@measuredintelligence/ingest-core"
import { IngestCall } from "@measuredintelligence/ingest-core/schemas"
import { Data, Schema } from "effect"

const TRACE_ID = Otlp.TraceId.make("0123456789abcdef0123456789abcdef")

const SPAN_ID = Otlp.SpanId.make("fedcba9876543210")

const START_NS = 1_700_000_000_123_000_000n

const END_NS = 1_700_000_001_623_000_000n

const AnyValue = Data.taggedEnum<Otlp.AnyValue>()

const str = (key: string, value: string): Otlp.KeyValue => ({ key, value: AnyValue.String({ value }) })

const int = (key: string, value: bigint): Otlp.KeyValue => ({ key, value: AnyValue.Int({ value }) })

const dbl = (key: string, value: number): Otlp.KeyValue => ({ key, value: AnyValue.Double({ value }) })

const strArr = (key: string, values: ReadonlyArray<string>): Otlp.KeyValue => ({
  key,
  value: AnyValue.Array({ values: values.map((value) => AnyValue.String({ value })) })
})

const makeSpan = (
  attributes: ReadonlyArray<Otlp.KeyValue>,
  overrides?: {
    readonly spanId?: Otlp.SpanId | undefined
    readonly parentSpanId?: Otlp.SpanId | undefined
    readonly startTimeUnixNano?: bigint | undefined
    readonly endTimeUnixNano?: bigint | undefined
    readonly events?: ReadonlyArray<Otlp.Event> | undefined
    readonly status?: Otlp.Status | undefined
  }
): Otlp.Span => ({
  traceId: TRACE_ID,
  spanId: overrides?.spanId ?? SPAN_ID,
  parentSpanId: overrides?.parentSpanId,
  name: "chat",
  kind: 3,
  startTimeUnixNano: overrides && "startTimeUnixNano" in overrides ? overrides.startTimeUnixNano : START_NS,
  endTimeUnixNano: overrides && "endTimeUnixNano" in overrides ? overrides.endTimeUnixNano : END_NS,
  attributes,
  events: overrides?.events ?? [],
  status: overrides?.status
})

const isValidIngestedCall = Schema.is(IngestCall.IngestedCall)

const runSingle = (
  span: Otlp.Span,
  resourceAttributes?: ReadonlyArray<Otlp.KeyValue>
): Ingest.ExtractedBatch =>
  Ingest.extractOtlp({
    resourceSpans: [{
      resource: resourceAttributes !== undefined ? { attributes: resourceAttributes } : undefined,
      scopeSpans: [{ spans: [span] }]
    }]
  })

const expectSuccess = (
  span: Otlp.Span,
  resourceAttributes?: ReadonlyArray<Otlp.KeyValue>
): IngestCall.IngestedCall => {
  const batch = runSingle(span, resourceAttributes)

  expect(batch.dropped).toEqual(IngestCall.emptyDroppedCounts())
  expect(batch.calls).toHaveLength(1)

  const call = batch.calls[0]!

  expect(isValidIngestedCall(call)).toBe(true)

  return call
}

const expectDropped = (span: Otlp.Span, reason: IngestCall.DropReason) => {
  const batch = runSingle(span)

  expect(batch.calls).toHaveLength(0)
  expect(batch.dropped).toEqual({ ...IngestCall.emptyDroppedCounts(), [reason]: 1 })
}

describe("GenAi adapter", () => {
  it("defers to downstream adapters when neither gen_ai.input.messages nor gen_ai.output.messages is present", () => {
    const contentOff = makeSpan([
      str("gen_ai.operation.name", "chat"),
      str("gen_ai.request.model", "gpt-4o"),
      str("ai.operationId", "ai.generateText.doGenerate")
    ])

    expectDropped(contentOff, "missing_content")

    const vercelWithGenAiMeta = makeSpan([
      str("gen_ai.operation.name", "chat"),
      str("gen_ai.request.model", "gpt-4o"),
      str("ai.operationId", "ai.generateText.doGenerate"),
      str("ai.prompt.messages", JSON.stringify([{ role: "user", content: "Hi" }])),
      str("ai.response.text", "Hello")
    ])

    expect(expectSuccess(vercelWithGenAiMeta).dialect).toBe("vercel_ai")
  })

  it("extracts multi-turn tool calls, reasoning, images, cache subtraction, tools, and metadata", () => {
    const span = makeSpan([
      str("gen_ai.operation.name", "chat"),
      str("gen_ai.request.model", "claude-sonnet-4"),
      str("gen_ai.response.model", "claude-sonnet-4-20250514"),
      str("gen_ai.conversation.id", "conv_12345678"),
      str("enduser.id", "user_42"),
      str(
        "gen_ai.system_instructions",
        JSON.stringify([
          { type: "text", content: "You are a helpful weather assistant." }
        ])
      ),
      str(
        "gen_ai.input.messages",
        JSON.stringify([
          {
            role: "user",
            parts: [
              { type: "text", content: "Check this sky photo and Paris weather" },
              { type: "uri", modality: "image", uri: "https://example.com/sky.png" },
              { type: "blob", modality: "image", mime_type: "image/jpeg", content: "aGVsbG8=" }
            ]
          },
          {
            role: "assistant",
            parts: [
              { type: "reasoning", content: "Need to look up Paris weather." },
              { type: "tool_call", id: "call_1", name: "get_weather", arguments: { city: "Paris", unit: "c" } }
            ]
          },
          {
            role: "tool",
            parts: [
              { type: "tool_call_response", id: "call_1", result: { temp: 18, sunny: true } }
            ]
          },
          {
            role: "user",
            parts: [{ type: "text", content: "Summarize briefly." }]
          }
        ])
      ),
      str(
        "gen_ai.output.messages",
        JSON.stringify([
          {
            role: "assistant",
            finish_reason: "stop",
            parts: [
              { type: "reasoning", content: "18C and sunny." },
              { type: "text", content: "It is 18C and sunny in Paris." }
            ]
          }
        ])
      ),
      str(
        "gen_ai.tool.definitions",
        JSON.stringify([
          {
            type: "function",
            name: "get_weather",
            description: "Get weather for a city",
            parameters: { type: "object", properties: { city: { type: "string" } } }
          }
        ])
      ),
      dbl("gen_ai.request.temperature", 0.3),
      dbl("gen_ai.request.top_p", 0.9),
      int("gen_ai.request.top_k", 40n),
      int("gen_ai.request.max_tokens", 512n),
      strArr("gen_ai.request.stop_sequences", ["END"]),
      int("gen_ai.request.seed", 7n),
      int("gen_ai.usage.input_tokens", 1000n),
      int("gen_ai.usage.output_tokens", 250n),
      int("gen_ai.usage.cache_read.input_tokens", 300n),
      int("gen_ai.usage.reasoning.output_tokens", 100n),
      dbl("gen_ai.usage.cost_usd", 0.0125)
    ])

    const call = expectSuccess(span)

    expect(call.dialect).toBe("gen_ai")
    expect(call.externalSpanId).toBe(`${TRACE_ID}:${SPAN_ID}`)
    expect(call.model).toBe("claude-sonnet-4-20250514")
    expect(call.session).toEqual({ id: "conv_12345678", via: "gen_ai.conversation.id" })
    expect(call.endUser).toBe("user_42")
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools).toHaveLength(1)
    expect(call.tools[0]?.name).toBe("get_weather")
    expect(call.at).toBe(1_700_000_000_123)

    expect(call.messages).toEqual([
      { role: "system", content: "You are a helpful weather assistant." },
      {
        role: "user",
        content: [
          { type: "text", text: "Check this sky photo and Paris weather" },
          { type: "image_url", image_url: { url: "https://example.com/sky.png" } },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,aGVsbG8=" } }
        ]
      },
      {
        role: "assistant",
        reasoning_content: "Need to look up Paris weather.",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            name: "get_weather",
            arguments: "{\"city\":\"Paris\",\"unit\":\"c\"}"
          }
        ]
      },
      {
        role: "tool",
        tool_call_id: "call_1",
        name: "get_weather",
        content: "{\"temp\":18,\"sunny\":true}"
      },
      { role: "user", content: "Summarize briefly." }
    ])

    expect(call.reply).toEqual({
      role: "assistant",
      content: "It is 18C and sunny in Paris.",
      reasoning_content: "18C and sunny."
    })

    expect(call.recorded.call.endpoint).toBe("otlp")
    expect(call.recorded.call.finish_reason).toBe("stop")
    expect(call.recorded.call.sampling).toEqual({
      temperature: 0.3,
      top_p: 0.9,
      top_k: 40,
      max_tokens: 512,
      stop: ["END"],
      seed: 7
    })
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 700,
      completion_tokens: 250,
      cached_input_tokens: 300,
      reasoning_tokens: 100,
      cost: 0.0125
    })
  })

  it("uses request model fallback, response finish_reasons, toolsCaptured false, and timestamp fallback", () => {
    const span = makeSpan(
      [
        str("gen_ai.request.model", "gpt-4.1-mini"),
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            { role: "user", parts: [{ type: "text", content: "Hello" }] }
          ])
        ),
        str(
          "gen_ai.output.messages",
          JSON.stringify([
            { role: "assistant", finish_reason: "stop", parts: [{ type: "text", content: "Hi!" }] }
          ])
        ),
        strArr("gen_ai.response.finish_reasons", ["length"])
      ],
      { startTimeUnixNano: undefined, endTimeUnixNano: END_NS }
    )

    const call = expectSuccess(span, [
      str("gen_ai.conversation.id", "sess_from_ctx"),
      str("enduser.id", "ctx-user"),
      str("measured.labels.env", "canary")
    ])

    expect(call.model).toBe("gpt-4.1-mini")
    expect(call.toolsCaptured).toBe(false)
    expect(call.tools).toEqual([])
    expect(call.recorded.call.finish_reason).toBe("length")
    expect(call.at).toBe(1_700_000_001_623)
    expect(call.session).toEqual({ id: "sess_from_ctx", via: "gen_ai.conversation.id" })
    expect(call.endUser).toBe("ctx-user")
    expect(call.labels).toEqual({ env: "canary" })
  })

  it("accepts plain-text, quoted JSON string, and rejects JSON object gen_ai.system_instructions", () => {
    const bracketSpan = makeSpan([
      str("gen_ai.operation.name", "chat"),
      str("gen_ai.system_instructions", "[IMPORTANT] Be concise."),
      str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Hi" }] }])),
      str(
        "gen_ai.output.messages",
        JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: "Hello" }] }])
      )
    ])

    expect(expectSuccess(bracketSpan).messages[0]).toEqual({ role: "system", content: "[IMPORTANT] Be concise." })

    const quotedSpan = makeSpan([
      str("gen_ai.operation.name", "chat"),
      str("gen_ai.system_instructions", JSON.stringify("Be brief.")),
      str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Hi" }] }]))
    ])

    expect(expectSuccess(quotedSpan).messages[0]).toEqual({ role: "system", content: "Be brief." })

    const objectSpan = makeSpan([
      str("gen_ai.operation.name", "chat"),
      str("gen_ai.system_instructions", JSON.stringify({ role: "system", content: "nope" })),
      str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Hi" }] }]))
    ])

    expectDropped(objectSpan, "malformed_messages")
  })

  it("fails with appropriate drop reasons for missing content, malformed tool args, unsupported audio, and bad JSON", () => {
    expectDropped(
      makeSpan([
        str("gen_ai.input.messages", "[]"),
        str("gen_ai.output.messages", "[]")
      ]),
      "missing_content"
    )

    expectDropped(
      makeSpan([
        str("gen_ai.input.messages", "{not json")
      ]),
      "malformed_messages"
    )

    expectDropped(
      makeSpan([
        str(
          "gen_ai.output.messages",
          JSON.stringify([
            {
              role: "assistant",
              parts: [{ type: "tool_call", id: "tc_1", name: "search", arguments: [1, 2, 3] }]
            }
          ])
        )
      ]),
      "malformed_tool_arguments"
    )

    expectDropped(
      makeSpan([
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            {
              role: "user",
              parts: [{ type: "uri", modality: "audio", uri: "https://example.com/clip.mp3" }]
            }
          ])
        )
      ]),
      "unsupported_content"
    )

    expectDropped(
      makeSpan([
        str(
          "gen_ai.output.messages",
          JSON.stringify([
            {
              role: "assistant",
              parts: [{ type: "text", content: "" }]
            }
          ])
        )
      ]),
      "missing_content"
    )
  })

  it("handles plain-string system_instructions, tool_call_response in user messages, response field, and empty response model fallback", () => {
    const span = makeSpan([
      str("gen_ai.response.model", "   "),
      str("gen_ai.request.model", "claude-haiku-4"),
      str("gen_ai.system_instructions", "true"),
      str(
        "gen_ai.input.messages",
        JSON.stringify([
          {
            role: "assistant",
            parts: [{ type: "tool_call", id: "c1", name: "lookup", arguments: { q: "docs" } }]
          },
          {
            role: "user",
            parts: [
              { type: "tool_call_response", id: "c1", response: "found 3 results" },
              { type: "text", content: "Now summarize." }
            ]
          }
        ])
      ),
      str(
        "gen_ai.output.messages",
        JSON.stringify([
          { role: "assistant", finish_reason: "stop", parts: [{ type: "text", content: "Summary." }] }
        ])
      ),
      strArr("gen_ai.response.finish_reasons", [""])
    ])

    const call = expectSuccess(span)

    expect(call.model).toBe("claude-haiku-4")
    expect(call.recorded.call.finish_reason).toBe("stop")
    expect(call.messages).toEqual([
      { role: "system", content: "true" },
      {
        role: "assistant",
        tool_calls: [{ id: "c1", type: "function", name: "lookup", arguments: "{\"q\":\"docs\"}" }]
      },
      { role: "tool", tool_call_id: "c1", name: "lookup", content: "found 3 results" },
      { role: "user", content: "Now summarize." }
    ])
  })

  it("classifies unmatched GenAI spans by operation name and model fallback", () => {
    expectDropped(makeSpan([str("gen_ai.operation.name", "generate_content")]), "missing_content")
    expectDropped(
      makeSpan([str("gen_ai.operation.name", "embeddings"), str("gen_ai.request.model", "text-embedding-3-small")]),
      "not_llm_span"
    )
    expectDropped(makeSpan([str("gen_ai.response.model", "gpt-4o")]), "missing_content")
  })

  it("drops non-LLM gen_ai.operation.name even when gen_ai.input.messages is attached", () => {
    expectDropped(
      makeSpan([
        str("gen_ai.operation.name", "invoke_agent"),
        str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Hi" }] }]))
      ]),
      "not_llm_span"
    )
  })

  it("sets toolsCaptured true for explicit empty gen_ai.tool.definitions and false when malformed", () => {
    const emptyTools = expectSuccess(
      makeSpan([
        str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Hi" }] }])),
        str("gen_ai.tool.definitions", "[]")
      ])
    )

    expect(emptyTools.toolsCaptured).toBe(true)
    expect(emptyTools.tools).toEqual([])

    const malformedTools = expectSuccess(
      makeSpan([
        str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Hi" }] }])),
        str("gen_ai.tool.definitions", "{not-json")
      ])
    )

    expect(malformedTools.toolsCaptured).toBe(false)
    expect(malformedTools.tools).toEqual([])
  })

  it("rejects empty blob content and invalid non-tool_call_response parts inside role tool messages", () => {
    expectDropped(
      makeSpan([
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            {
              role: "user",
              parts: [{ type: "blob", modality: "image", mime_type: "image/png", content: "" }]
            }
          ])
        )
      ]),
      "malformed_messages"
    )

    expectDropped(
      makeSpan([
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            {
              role: "tool",
              parts: [
                { type: "tool_call_response", id: "c1", result: "ok" },
                { type: "audio", content: "nope" }
              ]
            }
          ])
        )
      ]),
      "unsupported_content"
    )

    expectDropped(
      makeSpan([
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            {
              role: "tool",
              parts: [
                { type: "tool_call_response", id: "c1", result: "ok" },
                { type: 123 }
              ]
            }
          ])
        )
      ]),
      "malformed_messages"
    )
  })

  it("trims tool names and does not collide empty tool_call_id in toolNames", () => {
    const call = expectSuccess(
      makeSpan([
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            {
              role: "assistant",
              parts: [
                { type: "tool_call", id: "", name: "  first_tool  ", arguments: {} },
                { type: "tool_call", id: "call_2", name: "  second_tool  ", arguments: {} }
              ]
            },
            {
              role: "tool",
              parts: [
                { type: "tool_call_response", id: "", result: "anonymous" },
                { type: "tool_call_response", id: "call_2", result: "named" }
              ]
            }
          ])
        )
      ])
    )

    expect(call.messages).toEqual([
      {
        role: "assistant",
        tool_calls: [
          { id: "", type: "function", name: "first_tool", arguments: "{}" },
          { id: "call_2", type: "function", name: "second_tool", arguments: "{}" }
        ]
      },
      { role: "tool", tool_call_id: "", content: "anonymous" },
      { role: "tool", tool_call_id: "call_2", name: "second_tool", content: "named" }
    ])
  })

  it("preserves data URLs on blob parts, reads TTFT, pydantic/openai usage fallbacks, singular tool_call finish reason, and exception events", () => {
    const dataUrl = "data:image/png;base64,iVBORw0KGgo="

    const call = expectSuccess(
      makeSpan([
        str("gen_ai.operation.name", "chat"),
        str("gen_ai.request.model", "gpt-5"),
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            {
              role: "user",
              parts: [
                { type: "blob", modality: "image", mime_type: null, content: dataUrl }
              ]
            }
          ])
        ),
        str(
          "gen_ai.output.messages",
          JSON.stringify([
            {
              role: "assistant",
              finish_reason: "tool_call",
              parts: [
                { type: "tool_call", id: "tc_1", name: "lookup", arguments: { q: "sky" } }
              ]
            }
          ])
        ),
        dbl("gen_ai.client.operation.time_to_first_chunk", 0.312),
        int("gen_ai.usage.input_tokens", 500n),
        int("gen_ai.usage.output_tokens", 120n),
        int("gen_ai.usage.details.cache_read_tokens", 100n),
        int("gen_ai.usage.reasoning_tokens", 40n),
        dbl("operation.cost", 0.0042)
      ])
    )

    expect(call.messages).toEqual([
      {
        role: "user",
        content: [{ type: "image_url", image_url: { url: dataUrl } }]
      }
    ])
    expect(call.recorded.firstTokenMs).toBe(312)
    expect(call.recorded.call.finish_reason).toBe("tool_calls")
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 400,
      completion_tokens: 120,
      cached_input_tokens: 100,
      reasoning_tokens: 40,
      cost: 0.0042
    })

    const pydanticDetails = expectSuccess(
      makeSpan([
        str("gen_ai.operation.name", "chat"),
        str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Hi" }] }])),
        str(
          "gen_ai.output.messages",
          JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: "Hey" }] }])
        ),
        int("gen_ai.usage.input_tokens", 200n),
        int("gen_ai.usage.output_tokens", 80n),
        int("gen_ai.usage.details.reasoning_tokens", 30n)
      ])
    )

    expect(pydanticDetails.recorded.call.usage).toEqual({
      prompt_tokens: 200,
      completion_tokens: 80,
      reasoning_tokens: 30
    })

    const errored = expectSuccess(
      makeSpan(
        [
          str("gen_ai.operation.name", "chat"),
          str("gen_ai.request.model", "gpt-5"),
          str("gen_ai.input.messages", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Fail" }] }])),
          dbl("gen_ai.client.operation.time_to_first_chunk", 0.5)
        ],
        {
          status: { code: "error" },
          events: [
            {
              name: "exception",
              attributes: [
                str("exception.type", "RateLimitError"),
                str("exception.message", "Too many requests")
              ]
            }
          ]
        }
      )
    )

    expect(errored.recorded.firstTokenMs).toBeUndefined()
    expect(errored.recorded.call.error).toEqual({
      type: "RateLimitError",
      message: "Too many requests"
    })
  })

  it("normalizes uppercase/padded blob data URLs and rejects empty data URLs", () => {
    expectDropped(
      makeSpan([
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            {
              role: "user",
              parts: [{ type: "blob", modality: "image", content: "data:image/png;base64," }]
            }
          ])
        )
      ]),
      "malformed_messages"
    )

    expectDropped(
      makeSpan([
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            {
              role: "user",
              parts: [{ type: "blob", modality: "image", content: "data:image/png;base64,   " }]
            }
          ])
        )
      ]),
      "malformed_messages"
    )

    const normalized = expectSuccess(
      makeSpan([
        str(
          "gen_ai.input.messages",
          JSON.stringify([
            {
              role: "user",
              parts: [
                { type: "blob", modality: "image", content: "  DATA:image/png;base64,iVBORw0KGgo=  " }
              ]
            }
          ])
        )
      ])
    )

    expect(normalized.messages).toEqual([
      {
        role: "user",
        content: [{ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }]
      }
    ])
  })
})

describe("OpenInference adapter", () => {
  it("drops non-LLM OpenInference spans without indexed messages as not_llm_span", () => {
    const span = makeSpan([
      str("openinference.span.kind", "RETRIEVER"),
      str("input.value", "query"),
      str("gen_ai.request.model", "gpt-4o")
    ])

    expectDropped(span, "not_llm_span")
  })

  it("reconstructs multi-turn messages, multimodal contents, single-text collapse, tools, sampling, and cache tokens", () => {
    const span = makeSpan([
      str("openinference.span.kind", "LLM"),
      str("llm.model_name", "gpt-4o-2024-11-20"),
      str("session.id", "oi_session_99"),
      str("user.id", "alice@example.com"),
      strArr("tag.tags", ["prod", "support"]),
      str(
        "llm.invocation_parameters",
        JSON.stringify({
          temperature: 0.2,
          top_p: 0.95,
          max_tokens: 1024
        })
      ),
      str("llm.input_messages.0.message.role", "system"),
      str("llm.input_messages.0.message.contents.0.message_content.type", "text"),
      str("llm.input_messages.0.message.contents.0.message_content.text", "Be concise."),
      str("llm.input_messages.1.message.role", "user"),
      str("llm.input_messages.1.message.contents.0.message_content.type", "text"),
      str("llm.input_messages.1.message.contents.0.message_content.text", "Describe this chart."),
      str("llm.input_messages.1.message.contents.1.message_content.type", "image"),
      str(
        "llm.input_messages.1.message.contents.1.message_content.image.image_url.url",
        "https://example.com/chart.png"
      ),
      str("llm.input_messages.2.message.role", "assistant"),
      str("llm.input_messages.2.message.tool_calls.0.tool_call.id", "call_abc"),
      str("llm.input_messages.2.message.tool_calls.0.tool_call.function.name", "fetch_metrics"),
      str("llm.input_messages.2.message.tool_calls.0.tool_call.function.arguments", "{\"metric\":\"latency\"}"),
      str("llm.input_messages.3.message.role", "tool"),
      str("llm.input_messages.3.message.tool_call_id", "call_abc"),
      str("llm.input_messages.3.message.content", "{\"p99\":120}"),
      str("llm.output_messages.0.message.role", "assistant"),
      str("llm.output_messages.0.message.reasoning_content", "Latency is 120ms."),
      str("llm.output_messages.0.message.content", "The p99 latency is 120ms."),
      str("llm.tools.0.tool.name", "fetch_metrics"),
      str("llm.tools.0.tool.description", "Fetch service metrics"),
      str(
        "llm.tools.0.tool.json_schema",
        JSON.stringify({
          type: "object",
          properties: { metric: { type: "string" } }
        })
      ),
      str(
        "llm.tools.1.tool.json_schema",
        JSON.stringify({
          type: "function",
          function: {
            name: "alert_oncall",
            description: "Page on-call",
            parameters: { type: "object", properties: { severity: { type: "string" } } }
          }
        })
      ),
      int("llm.token_count.prompt", 800n),
      int("llm.token_count.completion", 150n),
      int("llm.token_count.prompt_details.cache_read", 200n),
      int("llm.token_count.completion_details.reasoning", 50n)
    ])

    const call = expectSuccess(span)

    expect(call.dialect).toBe("openinference")
    expect(call.model).toBe("gpt-4o-2024-11-20")
    // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: IngestSessionVia literal for session.id
    expect(call.session).toEqual({ id: "oi_session_99", via: "session_id" })
    expect(call.endUser).toBe("alice@example.com")
    expect(call.labels).toEqual({ prod: "", support: "" })
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools).toEqual([
      {
        type: "function",
        name: "fetch_metrics",
        description: "Fetch service metrics",
        parameters: { type: "object", properties: { metric: { type: "string" } } }
      },
      {
        type: "function",
        name: "alert_oncall",
        description: "Page on-call",
        parameters: { type: "object", properties: { severity: { type: "string" } } }
      }
    ])

    expect(call.messages).toEqual([
      { role: "system", content: "Be concise." },
      {
        role: "user",
        content: [
          { type: "text", text: "Describe this chart." },
          { type: "image_url", image_url: { url: "https://example.com/chart.png" } }
        ]
      },
      {
        role: "assistant",
        tool_calls: [
          {
            id: "call_abc",
            type: "function",
            name: "fetch_metrics",
            arguments: "{\"metric\":\"latency\"}"
          }
        ]
      },
      {
        role: "tool",
        tool_call_id: "call_abc",
        name: "fetch_metrics",
        content: "{\"p99\":120}"
      }
    ])

    expect(call.reply).toEqual({
      role: "assistant",
      content: "The p99 latency is 120ms.",
      reasoning_content: "Latency is 120ms."
    })

    expect(call.recorded.call.finish_reason).toBe("stop")
    expect(call.recorded.call.sampling).toEqual({
      temperature: 0.2,
      top_p: 0.95,
      max_tokens: 1024
    })
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 600,
      completion_tokens: 150,
      cached_input_tokens: 200,
      reasoning_tokens: 50
    })
  })

  it("handles missing_content, malformed_tool_arguments, and toolsCaptured false", () => {
    expectDropped(
      makeSpan([str("openinference.span.kind", "LLM")]),
      "missing_content"
    )

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.output_messages.0.message.role", "assistant"),
        str("llm.output_messages.0.message.tool_calls.0.tool_call.id", "tc_1"),
        str("llm.output_messages.0.message.tool_calls.0.tool_call.function.name", "run"),
        int("llm.output_messages.0.message.tool_calls.0.tool_call.function.arguments", 42n)
      ]),
      "malformed_tool_arguments"
    )

    const withoutTools = expectSuccess(
      makeSpan([
        str("llm.input_messages.0.message.role", "user"),
        str("llm.input_messages.0.message.content", "Ping"),
        str("llm.output_messages.0.message.role", "assistant"),
        str("llm.output_messages.0.message.tool_calls.0.tool_call.id", "tc_2"),
        str("llm.output_messages.0.message.tool_calls.0.tool_call.function.name", "pong")
      ])
    )

    expect(withoutTools.toolsCaptured).toBe(false)
    expect(withoutTools.recorded.call.finish_reason).toBe("tool_calls")
    expect(withoutTools.reply?.tool_calls?.[0]?.arguments).toBe("{}")
  })

  it("handles canonical image.image.url paths, numeric index sorting, empty assistant output, and malformed/unsupported inputs", () => {
    const sorted = expectSuccess(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.input_messages.10.message.role", "user"),
        str("llm.input_messages.10.message.content", "tenth"),
        str("llm.input_messages.0.message.role", "system"),
        str("llm.input_messages.0.message.content", "zeroth"),
        str("llm.input_messages.2.message.role", "user"),
        str("llm.input_messages.2.message.contents.0.message_content.type", "image"),
        str("llm.input_messages.2.message.contents.0.message_content.image.image.url", "https://example.com/a.png")
      ])
    )

    expect(sorted.messages).toEqual([
      { role: "system", content: "zeroth" },
      { role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }] },
      { role: "user", content: "tenth" }
    ])

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.output_messages.0.message.role", "assistant")
      ]),
      "missing_content"
    )

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.input_messages.0.message.content", "missing role")
      ]),
      "malformed_messages"
    )

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.input_messages.0.message.role", "user"),
        str("llm.input_messages.0.message.contents.0.message_content.type", "audio")
      ]),
      "unsupported_content"
    )
  })

  it("defers hybrid LLM spans without indexed messages to downstream adapters and drops non-LLM spans even with messages", () => {
    const hybrid = expectSuccess(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("langfuse.observation.input", JSON.stringify([{ role: "user", content: "Hello" }])),
        str("langfuse.observation.output", "World")
      ])
    )

    expect(hybrid.dialect).toBe("langfuse")
    expect(hybrid.messages).toEqual([{ role: "user", content: "Hello" }])
    expect(hybrid.reply).toEqual({ role: "assistant", content: "World" })

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "CHAIN"),
        str("llm.input_messages.0.message.role", "user"),
        str("llm.input_messages.0.message.content", "Hello")
      ]),
      "not_llm_span"
    )
  })

  it("rejects unknown explicit content types with text, malformed content buckets, and non-text assistant parts", () => {
    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.input_messages.0.message.role", "user"),
        str("llm.input_messages.0.message.contents.0.message_content.type", "audio"),
        str("llm.input_messages.0.message.contents.0.message_content.text", "transcript")
      ]),
      "unsupported_content"
    )

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.input_messages.0.message.role", "user"),
        int("llm.input_messages.0.message.contents.0.message_content.type", 42n),
        str("llm.input_messages.0.message.contents.0.message_content.text", "hi")
      ]),
      "malformed_messages"
    )

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.input_messages.0.message.role", "user"),
        str("llm.input_messages.0.message.contents.0.message_content.type", "text"),
        int("llm.input_messages.0.message.contents.0.message_content.text", 99n)
      ]),
      "malformed_messages"
    )

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.output_messages.0.message.role", "assistant"),
        str("llm.output_messages.0.message.contents.0.message_content.type", "image"),
        str(
          "llm.output_messages.0.message.contents.0.message_content.image.image_url.url",
          "https://example.com/out.png"
        )
      ]),
      "unsupported_content"
    )
  })

  it("gives measured.labels precedence over tag.tags and guards empty tool_call_id", () => {
    const call = expectSuccess(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        strArr("tag.tags", ["env:staging", "team:core"]),
        str("measured.labels.env", "prod"),
        str("llm.input_messages.0.message.role", "assistant"),
        str("llm.input_messages.0.message.tool_calls.0.tool_call.id", ""),
        str("llm.input_messages.0.message.tool_calls.0.tool_call.function.name", "  unkeyed_fn  "),
        str("llm.input_messages.1.message.role", "tool"),
        str("llm.input_messages.1.message.tool_call_id", ""),
        str("llm.input_messages.1.message.content", "result")
      ])
    )

    expect(call.labels).toEqual({ env: "prod", team: "core" })
    expect(call.messages).toEqual([
      {
        role: "assistant",
        tool_calls: [{ id: "", type: "function", name: "unkeyed_fn", arguments: "{}" }]
      },
      { role: "tool", tool_call_id: "", content: "result" }
    ])
  })

  it("skips Anthropic tool_use content parts, extracts reasoning/thinking content parts, reads llm.finish_reason, and falls back to invocation_parameters.model", () => {
    const anthropicCall = expectSuccess(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.response.model_name", "claude-sonnet-4-20250514"),
        str("llm.finish_reason", "length"),
        strArr("gen_ai.response.finish_reasons", ["stop"]),
        str("llm.input_messages.0.message.role", "user"),
        str("llm.input_messages.0.message.content", "Check the weather."),
        str("llm.input_messages.1.message.role", "assistant"),
        str("llm.input_messages.1.message.contents.0.message_content.type", "thinking"),
        str("llm.input_messages.1.message.contents.0.message_content.text", "I should call get_weather."),
        str("llm.input_messages.1.message.contents.1.message_content.type", "tool_use"),
        str("llm.input_messages.1.message.tool_calls.0.tool_call.id", "toolu_1"),
        str("llm.input_messages.1.message.tool_calls.0.tool_call.function.name", "get_weather"),
        str("llm.input_messages.1.message.tool_calls.0.tool_call.function.arguments", "{\"city\":\"Rome\"}"),
        str("llm.input_messages.2.message.role", "tool"),
        str("llm.input_messages.2.message.tool_call_id", "toolu_1"),
        str("llm.input_messages.2.message.content", "22C"),
        str("llm.output_messages.0.message.role", "assistant"),
        str("llm.output_messages.0.message.contents.0.message_content.type", "reasoning"),
        str("llm.output_messages.0.message.contents.0.message_content.text", "22C is mild."),
        str("llm.output_messages.0.message.contents.1.message_content.type", "text"),
        str("llm.output_messages.0.message.contents.1.message_content.text", "It is 22C in Rome."),
        str("llm.output_messages.0.message.contents.2.message_content.type", "tool_use"),
        str("llm.output_messages.0.message.tool_calls.0.tool_call.id", "toolu_2"),
        str("llm.output_messages.0.message.tool_calls.0.tool_call.function.name", "log_answer"),
        str("llm.output_messages.0.message.tool_calls.0.tool_call.function.arguments", "{}")
      ])
    )

    expect(anthropicCall.model).toBe("claude-sonnet-4-20250514")
    expect(anthropicCall.recorded.call.finish_reason).toBe("length")
    expect(anthropicCall.messages).toEqual([
      { role: "user", content: "Check the weather." },
      {
        role: "assistant",
        reasoning_content: "I should call get_weather.",
        tool_calls: [
          {
            id: "toolu_1",
            type: "function",
            name: "get_weather",
            arguments: "{\"city\":\"Rome\"}"
          }
        ]
      },
      { role: "tool", tool_call_id: "toolu_1", name: "get_weather", content: "22C" }
    ])
    expect(anthropicCall.reply).toEqual({
      role: "assistant",
      content: "It is 22C in Rome.",
      reasoning_content: "22C is mild.",
      tool_calls: [
        {
          id: "toolu_2",
          type: "function",
          name: "log_answer",
          arguments: "{}"
        }
      ]
    })

    const errorWithInvocationModel = expectSuccess(
      makeSpan(
        [
          str("openinference.span.kind", "LLM"),
          str("llm.invocation_parameters", JSON.stringify({ model: "gpt-4.1", temperature: 0 })),
          str("llm.input_messages.0.message.role", "user"),
          str("llm.input_messages.0.message.content", "Hello")
        ],
        {
          status: { code: "error", message: "Upstream 500" }
        }
      )
    )

    expect(errorWithInvocationModel.model).toBe("gpt-4.1")
    expect(errorWithInvocationModel.recorded.call.sampling).toEqual({ temperature: 0 })
    expect(errorWithInvocationModel.recorded.call.error).toEqual({ type: "error", message: "Upstream 500" })
  })

  it("restricts tool_use/reasoning to assistant, falls back to contents.j.tool_call, reads message_content.content, and prefers response models over request models", () => {
    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.input_messages.0.message.role", "user"),
        str("llm.input_messages.0.message.contents.0.message_content.type", "tool_use")
      ]),
      "unsupported_content"
    )

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.input_messages.0.message.role", "user"),
        str("llm.input_messages.0.message.contents.0.message_content.type", "reasoning"),
        str("llm.input_messages.0.message.contents.0.message_content.text", "secret")
      ]),
      "unsupported_content"
    )

    expectDropped(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.output_messages.0.message.role", "assistant"),
        str("llm.output_messages.0.message.contents.0.message_content.type", "tool_use")
      ]),
      "malformed_messages"
    )

    const fallbackAndContent = expectSuccess(
      makeSpan([
        str("openinference.span.kind", "LLM"),
        str("llm.request.model_name", "gpt-4.1-request"),
        str("llm.invocation_parameters", JSON.stringify({ model: "gpt-4.1-params" })),
        str("gen_ai.response.model", "gpt-4.1-2025-04-14"),
        str("llm.input_messages.0.message.role", "user"),
        str("llm.input_messages.0.message.contents.0.message_content.type", "text"),
        str("llm.input_messages.0.message.contents.0.message_content.content", "Look up flights"),
        str("llm.output_messages.0.message.role", "assistant"),
        str("llm.output_messages.0.message.contents.0.message_content.type", "reasoning"),
        str("llm.output_messages.0.message.contents.0.message_content.content", "Calling search_flights."),
        str("llm.output_messages.0.message.contents.1.message_content.type", "tool_use"),
        str("llm.output_messages.0.message.contents.1.tool_call.id", "tc_nested"),
        str("llm.output_messages.0.message.contents.1.tool_call.function.name", "search_flights"),
        str("llm.output_messages.0.message.contents.1.tool_call.function.arguments", "{\"to\":\"SFO\"}")
      ])
    )

    expect(fallbackAndContent.model).toBe("gpt-4.1-2025-04-14")
    expect(fallbackAndContent.messages).toEqual([{ role: "user", content: "Look up flights" }])
    expect(fallbackAndContent.reply).toEqual({
      role: "assistant",
      reasoning_content: "Calling search_flights.",
      tool_calls: [
        {
          id: "tc_nested",
          type: "function",
          name: "search_flights",
          arguments: "{\"to\":\"SFO\"}"
        }
      ]
    })
  })
})

describe("VercelAi adapter", () => {
  it("drops outer wrapper spans as not_llm_span even if ai.prompt.messages is attached", () => {
    const span = makeSpan([
      str("ai.operationId", "ai.generateText"),
      str("ai.model.id", "gpt-4o"),
      str("ai.prompt.messages", JSON.stringify([{ role: "user", content: "hi" }]))
    ])

    expectDropped(span, "not_llm_span")
  })

  it("extracts multi-turn messages, tool calls, reasoning, images, firstTokenMs, tools, and cache subtraction", () => {
    const span = makeSpan([
      str("ai.operationId", "ai.streamText.doStream"),
      str("ai.model.id", "claude-sonnet-4"),
      str("ai.response.model", "claude-sonnet-4-20250514"),
      str("ai.telemetry.metadata.sessionId", "vercel_sess_01"),
      str("ai.telemetry.metadata.userId", "u_987"),
      str("ai.telemetry.metadata.team", "growth"),
      str(
        "ai.prompt.messages",
        JSON.stringify([
          { role: "system", content: [{ type: "text", text: "You help book flights." }] },
          {
            role: "user",
            content: [
              { type: "text", text: "Look at my ticket." },
              { type: "image", image: "https://example.com/ticket.png" },
              { type: "image", image: "aW1n", mimeType: "image/png" }
            ]
          },
          {
            role: "assistant",
            content: [
              { type: "reasoning", text: "Checking flight status." },
              { type: "tool-call", toolCallId: "tc_1", toolName: "lookup_flight", input: { code: "AF123" } }
            ]
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "tc_1",
                toolName: "lookup_flight",
                output: { type: "json", value: { status: "on-time" } }
              }
            ]
          }
        ])
      ),
      str("ai.response.reasoning", "Now I should notify the user via tool."),
      str(
        "ai.response.toolCalls",
        JSON.stringify([
          { toolCallId: "tc_2", toolName: "send_update", args: { message: "Flight AF123 is on time" } }
        ])
      ),
      str("ai.response.finishReason", "tool-calls"),
      strArr("ai.prompt.tools", [
        JSON.stringify({
          type: "function",
          name: "lookup_flight",
          description: "Look up flight",
          inputSchema: { type: "object", properties: { code: { type: "string" } } }
        }),
        JSON.stringify({
          type: "function",
          name: "send_update",
          description: "Send user update",
          parameters: { type: "object", properties: { message: { type: "string" } } }
        })
      ]),
      dbl("ai.settings.temperature", 0.5),
      dbl("ai.settings.topP", 0.85),
      int("ai.settings.topK", 32n),
      int("ai.settings.maxOutputTokens", 2048n),
      strArr("ai.settings.stopSequences", ["STOP"]),
      int("ai.settings.seed", 42n),
      int("ai.usage.inputTokens", 1200n),
      int("ai.usage.outputTokens", 180n),
      int("ai.usage.cachedInputTokens", 400n),
      int("ai.usage.reasoningTokens", 60n),
      dbl("ai.response.msToFirstChunk", 245.5)
    ])

    const call = expectSuccess(span)

    expect(call.dialect).toBe("vercel_ai")
    expect(call.model).toBe("claude-sonnet-4-20250514")
    // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: IngestSessionVia literal for sessionId metadata
    expect(call.session).toEqual({ id: "vercel_sess_01", via: "session_id" })
    expect(call.endUser).toBe("u_987")
    expect(call.labels).toEqual({ team: "growth" })
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools).toHaveLength(2)
    expect(call.tools[0]?.name).toBe("lookup_flight")
    expect(call.tools[0]?.parameters).toEqual({ type: "object", properties: { code: { type: "string" } } })

    expect(call.messages).toEqual([
      { role: "system", content: "You help book flights." },
      {
        role: "user",
        content: [
          { type: "text", text: "Look at my ticket." },
          { type: "image_url", image_url: { url: "https://example.com/ticket.png" } },
          { type: "image_url", image_url: { url: "data:image/png;base64,aW1n" } }
        ]
      },
      {
        role: "assistant",
        reasoning_content: "Checking flight status.",
        tool_calls: [
          {
            id: "tc_1",
            type: "function",
            name: "lookup_flight",
            arguments: "{\"code\":\"AF123\"}"
          }
        ]
      },
      {
        role: "tool",
        tool_call_id: "tc_1",
        name: "lookup_flight",
        content: "{\"status\":\"on-time\"}"
      }
    ])

    expect(call.reply).toEqual({
      role: "assistant",
      reasoning_content: "Now I should notify the user via tool.",
      tool_calls: [
        {
          id: "tc_2",
          type: "function",
          name: "send_update",
          arguments: "{\"message\":\"Flight AF123 is on time\"}"
        }
      ]
    })

    expect(call.recorded.firstTokenMs).toBe(245.5)
    expect(call.recorded.call.finish_reason).toBe("tool_calls")
    expect(call.recorded.call.sampling).toEqual({
      temperature: 0.5,
      top_p: 0.85,
      top_k: 32,
      max_tokens: 2048,
      stop: ["STOP"],
      seed: 42
    })
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 800,
      completion_tokens: 180,
      cached_input_tokens: 400,
      reasoning_tokens: 60
    })
  })

  it("supports generateObject, model/usage/finishReason fallbacks, and toolsCaptured false", () => {
    const span = makeSpan([
      str("ai.operationId", "ai.generateObject.doGenerate"),
      str("gen_ai.request.model", "gpt-4o-mini"),
      str(
        "ai.prompt.messages",
        JSON.stringify([
          { role: "user", content: [{ type: "text", text: "Extract JSON" }] }
        ])
      ),
      str("ai.response.object", "{\"ok\":true}"),
      int("ai.usage.promptTokens", 50n),
      int("ai.usage.completionTokens", 10n),
      strArr("gen_ai.response.finish_reasons", ["stop"])
    ])

    const call = expectSuccess(span)

    expect(call.model).toBe("gpt-4o-mini")
    expect(call.toolsCaptured).toBe(false)
    expect(call.messages).toEqual([{ role: "user", content: "Extract JSON" }])
    expect(call.reply).toEqual({ role: "assistant", content: "{\"ok\":true}" })
    expect(call.recorded.call.finish_reason).toBe("stop")
    expect(call.recorded.call.usage).toEqual({ prompt_tokens: 50, completion_tokens: 10 })
    expect(call.recorded.firstTokenMs).toBeUndefined()
  })

  it("returns failure drop reasons for missing content, malformed tool args, and unsupported files", () => {
    expectDropped(
      makeSpan([str("ai.operationId", "ai.generateText.doGenerate")]),
      "missing_content"
    )

    expectDropped(
      makeSpan([
        str("ai.operationId", "ai.generateText.doGenerate"),
        str(
          "ai.response.toolCalls",
          JSON.stringify([
            { toolCallId: "tc_bad", toolName: "calc", args: 999 }
          ])
        )
      ]),
      "malformed_tool_arguments"
    )

    expectDropped(
      makeSpan([
        str("ai.operationId", "ai.generateText.doGenerate"),
        str(
          "ai.prompt.messages",
          JSON.stringify([
            {
              role: "user",
              content: [{ type: "file", mediaType: "application/pdf", data: "JVBERi0xLjQ=" }]
            }
          ])
        )
      ]),
      "unsupported_content"
    )
  })

  it("matches spans with ai.prompt.messages and no ai.operationId, supports image file parts, default png mime, and empty response model fallback", () => {
    const span = makeSpan([
      str("ai.response.model", ""),
      str("ai.model.id", "gemini-2.5-pro"),
      str("ai.response.finishReason", ""),
      strArr("gen_ai.response.finish_reasons", ["stop"]),
      str(
        "ai.prompt.messages",
        JSON.stringify([
          {
            role: "user",
            content: [
              { type: "image", image: "YWJj" },
              { type: "file", mediaType: "image/webp", data: "ZGVm" }
            ]
          }
        ])
      ),
      str("ai.response.text", "Got both images.")
    ])

    const call = expectSuccess(span)

    expect(call.model).toBe("gemini-2.5-pro")
    expect(call.recorded.call.finish_reason).toBe("stop")
    expect(call.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: "data:image/png;base64,YWJj" } },
          { type: "image_url", image_url: { url: "data:image/webp;base64,ZGVm" } }
        ]
      }
    ])
    expect(call.reply).toEqual({ role: "assistant", content: "Got both images." })
  })

  it("merges measured.labels over ai.telemetry.metadata without duplicating reserved session/user keys", () => {
    const call = expectSuccess(
      makeSpan([
        str("ai.operationId", "ai.generateText.doGenerate"),
        str("ai.telemetry.metadata.sessionId", "sess_meta"),
        str("ai.telemetry.metadata.userId", "user_meta"),
        str("ai.telemetry.metadata.team", "growth"),
        str("ai.telemetry.metadata.tier", "pro"),
        str("measured.labels.team", "platform"),
        str("ai.prompt.messages", JSON.stringify([{ role: "user", content: "Hello" }])),
        str("ai.response.text", "Hi")
      ])
    )

    // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: SessionVia literal for sessionId metadata
    expect(call.session).toEqual({ id: "sess_meta", via: "session_id" })
    expect(call.endUser).toBe("user_meta")
    expect(call.labels).toEqual({ team: "platform", tier: "pro" })
  })

  it("keeps valid tools when ai.prompt.tools has a bad entry, marks explicit empty tools captured, and decodes msToFirstChunk", () => {
    const mixed = expectSuccess(
      makeSpan([
        str("ai.operationId", "ai.streamText.doStream"),
        str("ai.prompt.messages", JSON.stringify([{ role: "user", content: "Hello" }])),
        str("ai.response.text", "Hi"),
        strArr("ai.prompt.tools", [
          JSON.stringify({
            type: "function",
            name: "valid_tool",
            description: "Works",
            parameters: { type: "object" }
          }),
          "{not-json"
        ]),
        str("ai.response.msToFirstChunk", "123.5")
      ])
    )

    expect(mixed.toolsCaptured).toBe(true)
    expect(mixed.tools).toHaveLength(1)
    expect(mixed.tools[0]?.name).toBe("valid_tool")
    expect(mixed.recorded.firstTokenMs).toBe(123.5)

    const emptyTools = expectSuccess(
      makeSpan([
        str("ai.operationId", "ai.generateText.doGenerate"),
        str("ai.prompt.messages", JSON.stringify([{ role: "user", content: "Hello" }])),
        str("ai.prompt.tools", "[]"),
        dbl("ai.response.msToFirstChunk", -5)
      ])
    )

    expect(emptyTools.toolsCaptured).toBe(true)
    expect(emptyTools.tools).toEqual([])
    expect(emptyTools.recorded.firstTokenMs).toBeUndefined()
  })

  it("defers hybrid LLM spans without ai content to downstream adapters and validates non-tool-result parts in tool messages", () => {
    const hybrid = expectSuccess(
      makeSpan([
        str("ai.operationId", "ai.generateText.doGenerate"),
        str("langfuse.observation.input", JSON.stringify([{ role: "user", content: "From Langfuse" }])),
        str("langfuse.observation.output", "Reply")
      ])
    )

    expect(hybrid.dialect).toBe("langfuse")
    expect(hybrid.messages).toEqual([{ role: "user", content: "From Langfuse" }])

    const hybridWithAiPrompt = expectSuccess(
      makeSpan([
        str("ai.operationId", "ai.generateText.doGenerate"),
        str("ai.prompt", "unparsed prompt wrapper"),
        str("langfuse.observation.input", JSON.stringify([{ role: "user", content: "From Langfuse with ai.prompt" }])),
        str("langfuse.observation.output", "Reply")
      ])
    )

    expect(hybridWithAiPrompt.dialect).toBe("langfuse")
    expect(hybridWithAiPrompt.messages).toEqual([{ role: "user", content: "From Langfuse with ai.prompt" }])

    expectDropped(
      makeSpan([
        str("ai.operationId", "ai.generateText.doGenerate"),
        str(
          "ai.prompt.messages",
          JSON.stringify([
            {
              role: "tool",
              content: [
                { type: "tool-result", toolCallId: "tc_1", toolName: "fn", result: "ok" },
                { type: "audio", data: "abc" }
              ]
            }
          ])
        )
      ]),
      "unsupported_content"
    )

    const trimmedAndGuarded = expectSuccess(
      makeSpan([
        str("ai.operationId", "ai.generateText.doGenerate"),
        str(
          "ai.prompt.messages",
          JSON.stringify([
            {
              role: "assistant",
              content: [{ type: "tool-call", toolCallId: "", toolName: "  anon_fn  ", args: {} }]
            },
            {
              role: "tool",
              content: [{ type: "tool-result", toolCallId: "", result: "done" }]
            }
          ])
        )
      ])
    )

    expect(trimmedAndGuarded.messages).toEqual([
      {
        role: "assistant",
        tool_calls: [{ id: "", type: "function", name: "anon_fn", arguments: "{}" }]
      },
      { role: "tool", tool_call_id: "", content: "done" }
    ])
  })

  it("propagates v7 ai.settings.context from root invoke_agent to child gen_ai chat span and reads v7 legacy context and token details", () => {
    const rootId = Otlp.SpanId.make("1111111111111111")
    const childId = Otlp.SpanId.make("2222222222222222")

    const batch = Ingest.extractOtlp({
      resourceSpans: [{
        scopeSpans: [{
          spans: [
            makeSpan(
              [
                str("gen_ai.operation.name", "invoke_agent"),
                str("ai.settings.context.sessionId", "v7_sess_01"),
                str("ai.settings.context.userId", "v7_user_01"),
                str("ai.settings.context.env", "prod")
              ],
              { spanId: rootId }
            ),
            makeSpan(
              [
                str("gen_ai.operation.name", "chat"),
                str("gen_ai.request.model", "gpt-5"),
                str(
                  "gen_ai.input.messages",
                  JSON.stringify([{ role: "user", parts: [{ type: "text", content: "Hi" }] }])
                ),
                str(
                  "gen_ai.output.messages",
                  JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: "Hello" }] }])
                )
              ],
              { spanId: childId, parentSpanId: rootId }
            )
          ]
        }]
      }]
    })

    expect(batch.dropped).toEqual({ ...IngestCall.emptyDroppedCounts(), not_llm_span: 1 })
    expect(batch.calls).toHaveLength(1)

    const childCall = batch.calls[0]!

    expect(isValidIngestedCall(childCall)).toBe(true)
    expect(childCall.dialect).toBe("gen_ai")
    // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: SessionVia literal for Vercel context sessionId
    expect(childCall.session).toEqual({ id: "v7_sess_01", via: "session_id" })
    expect(childCall.endUser).toBe("v7_user_01")
    expect(childCall.labels).toEqual({ env: "prod" })

    const v7Legacy = expectSuccess(
      makeSpan([
        str("ai.operationId", "ai.generateText.doGenerate"),
        str("ai.model.id", "claude-sonnet-4"),
        str("ai.settings.context.sessionId", "v7_legacy_sess"),
        str("ai.settings.context.userId", "v7_legacy_user"),
        str("ai.settings.context.env", "preview"),
        str("ai.prompt.messages", JSON.stringify([{ role: "user", content: "Hi" }])),
        str("ai.response.text", "Hello"),
        int("ai.usage.inputTokens", 900n),
        int("ai.usage.outputTokens", 200n),
        int("ai.usage.inputTokenDetails.cacheReadTokens", 300n),
        int("ai.usage.outputTokenDetails.reasoningTokens", 50n)
      ])
    )

    expect(v7Legacy.dialect).toBe("vercel_ai")
    // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: SessionVia literal for Vercel context sessionId
    expect(v7Legacy.session).toEqual({ id: "v7_legacy_sess", via: "session_id" })
    expect(v7Legacy.endUser).toBe("v7_legacy_user")
    expect(v7Legacy.labels).toEqual({ env: "preview" })
    expect(v7Legacy.recorded.call.usage).toEqual({
      prompt_tokens: 600,
      completion_tokens: 200,
      cached_input_tokens: 300,
      reasoning_tokens: 50
    })
  })

  it("gives metadata labels deterministic precedence over settings.context, prefers structured token details over flat aliases, and suppresses firstTokenMs on errored spans without reply", () => {
    const call = expectSuccess(
      makeSpan([
        str("ai.operationId", "ai.streamText.doStream"),
        str("ai.telemetry.metadata.env", "prod"),
        str("ai.settings.context.env", "preview"),
        str("ai.settings.context.region", "us-east"),
        str("ai.prompt.messages", JSON.stringify([{ role: "user", content: "Hello" }])),
        str("ai.response.text", "World"),
        int("ai.usage.inputTokens", 500n),
        int("ai.usage.outputTokens", 100n),
        int("ai.usage.cachedInputTokens", 0n),
        int("ai.usage.inputTokenDetails.cacheReadTokens", 80n),
        int("ai.usage.reasoningTokens", 0n),
        int("ai.usage.outputTokenDetails.reasoningTokens", 25n)
      ])
    )

    expect(call.labels).toEqual({ env: "prod", region: "us-east" })
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 420,
      completion_tokens: 100,
      cached_input_tokens: 80,
      reasoning_tokens: 25
    })

    const erroredStream = expectSuccess(
      makeSpan(
        [
          str("ai.operationId", "ai.streamText.doStream"),
          str("ai.prompt.messages", JSON.stringify([{ role: "user", content: "Stream this" }])),
          dbl("ai.response.msToFirstChunk", 180)
        ],
        {
          status: { code: "error", message: "Stream aborted" }
        }
      )
    )

    expect(erroredStream.reply).toBeUndefined()
    expect(erroredStream.recorded.firstTokenMs).toBeUndefined()
    expect(erroredStream.recorded.call.error).toEqual({ type: "error", message: "Stream aborted" })
  })
})
