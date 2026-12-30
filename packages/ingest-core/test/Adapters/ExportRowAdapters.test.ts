import { describe, expect, it } from "@effect/vitest"
import { Ingest } from "@measuredintelligence/ingest-core"
import { IngestCall } from "@measuredintelligence/ingest-core/schemas"
import { Schema } from "effect"

const isIngestedCall = Schema.is(IngestCall.IngestedCall)

const searchTool = {
  type: "function",
  function: {
    name: "search_docs",
    description: "Search internal docs",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"]
    }
  }
}

describe("BraintrustExport", () => {
  it("extracts a Braintrust JSONL LLM row with metrics, metadata tools, sampling, session, and usage", () => {
    const batch = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-row-1",
        span_id: "bt-span-1",
        root_span_id: "bt-root-1",
        span_attributes: { type: "llm", name: "chat.completions.create" },
        input: [
          { role: "system", content: "You are concise." },
          { role: "user", content: "Find the refund policy." }
        ],
        output: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "search_docs", arguments: "{\"query\":\"refund\"}" }
                }
              ]
            }
          }
        ],
        metrics: {
          start: 1712345678.25,
          end: 1712345679.75,
          prompt_tokens: 1000,
          completion_tokens: 120,
          prompt_cached_tokens: 400,
          completion_reasoning_tokens: 30,
          estimated_cost: 0.0042,
          time_to_first_token: 0.35
        },
        metadata: {
          model: "gpt-4o-2024-08-06",
          tools: [searchTool],
          temperature: 0.2,
          max_tokens: 512,
          top_p: 0.9,
          stop: ["DONE"],
          tool_choice: "auto",
          session_id: "session_bt_12345",
          user_id: "user@example.com"
        },
        created: "2024-04-05T19:34:38.000Z",
        error: null,
        tags: ["env:prod", "support"]
      }
    ])

    expect(batch.calls).toHaveLength(1)
    expect(batch.dropped).toEqual(IngestCall.emptyDroppedCounts())

    const call = batch.calls[0]!

    expect(isIngestedCall(call)).toBe(true)
    expect(call.dialect).toBe("braintrust_export")
    expect(call.externalSpanId).toBe("bt-span-1")
    expect(call.traceKey).toBe("bt-root-1")
    expect(call.model).toBe("gpt-4o-2024-08-06")
    expect(call.messages).toEqual([
      { role: "system", content: "You are concise." },
      { role: "user", content: "Find the refund policy." }
    ])
    expect(call.reply).toEqual({
      role: "assistant",
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          name: "search_docs",
          arguments: "{\"query\":\"refund\"}"
        }
      ]
    })
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools).toHaveLength(1)
    expect(call.tools[0]?.name).toBe("search_docs")
    expect(call.recorded.call.endpoint).toBe("otlp")
    expect(call.recorded.call.finish_reason).toBe("tool_calls")
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 600,
      completion_tokens: 120,
      cached_input_tokens: 400,
      reasoning_tokens: 30,
      cost: 0.0042
    })
    expect(call.recorded.call.time).toEqual({ start: 1712345678.25, end: 1712345679.75 })
    expect(call.at).toBe(1712345678250)
    expect(call.recorded.firstTokenMs).toBe(350)
    expect(call.recorded.call.sampling).toEqual({
      temperature: 0.2,
      max_tokens: 512,
      top_p: 0.9,
      stop: ["DONE"],
      tool_choice: "auto"
    })
    expect(call.session).toBe("session_bt_12345")
    expect(call.endUser).toBe("user@example.com")
    expect(call.labels).toEqual({ env: "prod", support: "" })
  })

  it("drops non-LLM Braintrust rows as not_llm_span and non-object rows as malformed_messages", () => {
    const types = ["task", "tool", "function", "eval", "score"]

    const batch = Ingest.extractRows(
      "braintrust_export",
      types.map((type) => ({
        id: `bt-${type}`,
        span_attributes: { type },
        input: "hello",
        output: "world"
      }))
    )

    expect(batch.calls).toHaveLength(0)
    expect(batch.dropped.not_llm_span).toBe(types.length)

    const nonObject = Ingest.extractRows("braintrust_export", [null, 42, "bad-row"])

    expect(nonObject.calls).toHaveLength(0)
    expect(nonObject.dropped.malformed_messages).toBe(3)
  })

  it("handles Parquet stringified objects, millisecond metrics, input tools, created fallback, and structured errors", () => {
    const batch = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-parquet-1",
        span_attributes: JSON.stringify({ type: "LLM" }),
        input: JSON.stringify({
          system: "System prompt",
          messages: [{ role: "user", content: "Hi" }],
          tools: [searchTool]
        }),
        output: JSON.stringify({ role: "assistant", content: "Hello!" }),
        metrics: JSON.stringify({
          start: 1712345678500,
          end: 1712345680000
        }),
        metadata: JSON.stringify({ model: "gpt-4o-mini" })
      },
      {
        id: "bt-err-obj",
        span_attributes: { type: "llm" },
        input: { system: "Rule", prompt: "Explain taxes" },
        output: "{}",
        created: "2026-04-02T10:00:00.000Z",
        error: JSON.stringify({ type: "RateLimitError", message: "Too many requests", status_code: 429 })
      },
      {
        id: "bt-err-canon",
        span_attributes: { type: "llm" },
        input: { role: "user", content: "Single message object" },
        output: "[]",
        error: { code: "ECONNRESET" }
      }
    ])

    expect(batch.calls).toHaveLength(3)
    expect(batch.dropped).toEqual(IngestCall.emptyDroppedCounts())

    const msCall = batch.calls[0]!

    expect(msCall.externalSpanId).toBe("bt-parquet-1")
    expect(msCall.traceKey).toBe("bt-parquet-1")
    expect(msCall.model).toBe("gpt-4o-mini")
    expect(msCall.toolsCaptured).toBe(true)
    expect(msCall.tools).toHaveLength(1)
    expect(msCall.messages).toEqual([
      { role: "system", content: "System prompt" },
      { role: "user", content: "Hi" }
    ])
    expect(msCall.reply).toEqual({ role: "assistant", content: "Hello!" })
    expect(msCall.recorded.call.time).toEqual({ start: 1712345678.5, end: 1712345680 })
    expect(msCall.at).toBe(1712345678500)

    const errCall = batch.calls[1]!

    expect(errCall.toolsCaptured).toBe(false)
    expect(errCall.messages).toEqual([
      { role: "system", content: "Rule" },
      { role: "user", content: "Explain taxes" }
    ])
    expect(errCall.reply).toBeUndefined()
    expect(errCall.at).toBe(Date.parse("2026-04-02T10:00:00.000Z"))
    expect(errCall.recorded.call.time).toEqual({ start: Date.parse("2026-04-02T10:00:00.000Z") / 1000 })
    expect(errCall.recorded.call.error).toEqual({
      type: "RateLimitError",
      message: "Too many requests",
      status_code: 429
    })
    expect(errCall.recorded.call.finish_reason).toBeNull()

    const canonCall = batch.calls[2]!

    expect(canonCall.messages).toEqual([{ role: "user", content: "Single message object" }])
    expect(canonCall.reply).toBeUndefined()
    expect(canonCall.recorded.call.error).toEqual({ type: "error", message: "{\"code\": \"ECONNRESET\"}" })
  })

  it("unwraps JSON-encoded strings and drops null/empty or malformed input content", () => {
    const batch = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-quoted",
        span_attributes: { type: "llm" },
        input: JSON.stringify("Hello"),
        output: JSON.stringify("World")
      },
      {
        id: "bt-missing-str-null",
        span_attributes: { type: "llm" },
        input: "null"
      },
      {
        id: "bt-missing-null",
        span_attributes: { type: "llm" },
        input: null
      },
      {
        id: "bt-missing-empty-obj",
        span_attributes: { type: "llm" },
        input: "{}"
      },
      {
        id: "bt-missing-empty-str",
        span_attributes: { type: "llm" },
        input: ""
      },
      {
        id: "bt-malformed-role",
        span_attributes: { type: "llm" },
        input: [{ role: "invalid_role", content: "oops" }]
      },
      {
        id: "bt-malformed-messages",
        span_attributes: { type: "llm" },
        input: { messages: 42 }
      }
    ])

    expect(batch.calls).toHaveLength(1)
    expect(batch.calls[0]?.messages).toEqual([{ role: "user", content: "Hello" }])
    expect(batch.calls[0]?.reply).toEqual({ role: "assistant", content: "World" })
    expect(batch.dropped.missing_content).toBe(4)
    expect(batch.dropped.malformed_messages).toBe(2)
  })

  it("supports metric aliases, duration fallback, metadata finish_reason, stringified TTFT, sub-millisecond epochs, span_id fallback, empty tools, output-only rows, and deep error sanitization", () => {
    const batch = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-fallback-id",
        span_id: "s".repeat(300),
        span_attributes: { type: "llm" },
        input: "Use aliases",
        output: { role: "assistant", content: "Done" },
        metrics: {
          start: 1712345678250000,
          end: 1712345679750000000,
          input_tokens: 500,
          output_tokens: 80,
          cached_input_tokens: 200,
          reasoning_tokens: 25,
          cost: 0.0019,
          time_to_first_token: "0.42"
        },
        metadata: {
          tools: [],
          finish_reason: "max_tokens"
        },
        error: "null"
      },
      {
        id: "bt-duration-and-nested-err",
        span_attributes: { type: "llm" },
        input: "Trigger nested error",
        metrics: {
          start: 1712345678,
          duration: 1.5
        },
        error: {
          type: "ServiceUnavailable",
          status_code: "503",
          traceback: "top-level secret",
          cause: { stack: "nested secret", detail: "boom" },
          frames: [{ stacktrace: "array secret", site: "upstream" }]
        }
      },
      {
        id: "bt-output-only",
        span_attributes: { type: "llm" },
        input: "null",
        output: { role: "assistant", content: "Output-only reply" },
        metadata: { stop_reason: "end_turn" }
      }
    ])

    expect(batch.calls).toHaveLength(3)
    expect(batch.dropped).toEqual(IngestCall.emptyDroppedCounts())

    const aliasCall = batch.calls[0]!

    expect(isIngestedCall(aliasCall)).toBe(true)
    expect(aliasCall.externalSpanId).toBe("bt-fallback-id")
    expect(aliasCall.traceKey).toBe("bt-fallback-id")
    expect(aliasCall.toolsCaptured).toBe(true)
    expect(aliasCall.tools).toEqual([])
    expect(aliasCall.recorded.call.finish_reason).toBe("length")
    expect(aliasCall.recorded.call.error).toBeUndefined()
    expect(aliasCall.recorded.firstTokenMs).toBe(420)
    expect(aliasCall.at).toBe(1712345678250)
    expect(aliasCall.recorded.call.time).toEqual({ start: 1712345678.25, end: 1712345679.75 })
    expect(aliasCall.recorded.call.usage).toEqual({
      prompt_tokens: 300,
      completion_tokens: 80,
      cached_input_tokens: 200,
      reasoning_tokens: 25,
      cost: 0.0019
    })

    const nestedErrCall = batch.calls[1]!

    expect(nestedErrCall.recorded.call.time).toEqual({ start: 1712345678, end: 1712345679.5 })
    expect(nestedErrCall.recorded.call.error).toEqual({
      type: "ServiceUnavailable",
      message: "{\"cause\": {\"detail\": \"boom\"}, \"frames\": [{\"site\": \"upstream\"}]}",
      status_code: 503
    })
    expect(nestedErrCall.recorded.call.error?.message).not.toContain("secret")

    const outputOnlyCall = batch.calls[2]!

    expect(isIngestedCall(outputOnlyCall)).toBe(true)
    expect(outputOnlyCall.messages).toEqual([])
    expect(outputOnlyCall.reply).toEqual({ role: "assistant", content: "Output-only reply" })
    expect(outputOnlyCall.recorded.call.finish_reason).toBe("stop")

    const subMsBatch = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-subms-duration",
        root_span_id: "root-subms",
        span_attributes: { type: "llm" },
        input: [{ role: "user", content: "Hi" }],
        output: { role: "assistant", content: "Hey" },
        metrics: { start: 1712345678, duration: 0.842193 }
      }
    ])

    expect(subMsBatch.calls).toHaveLength(1)
    expect(subMsBatch.calls[0]!.recorded.call.time).toEqual({ start: 1712345678, end: 1712345678.842 })
  })

  it("drops braintrust_attachment image parts as unsupported_content and omits firstTokenMs on errored rows without a reply", () => {
    const attachmentBatch = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-attachment-img",
        span_attributes: { type: "llm" },
        input: [
          {
            role: "user",
            content: [
              { type: "text", text: "Describe this image." },
              {
                type: "image_url",
                image_url: {
                  url: {
                    type: "braintrust_attachment",
                    key: "att-123",
                    filename: "photo.png",
                    content_type: "image/png"
                  }
                }
              }
            ]
          }
        ],
        output: { role: "assistant", content: "A photo." }
      }
    ])

    expect(attachmentBatch.calls).toHaveLength(0)
    expect(attachmentBatch.dropped.unsupported_content).toBe(1)

    const errorBatch = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-err-no-reply-ttft",
        span_attributes: { type: "llm" },
        input: [{ role: "user", content: "Hello" }],
        metrics: {
          start: 1712345678,
          end: 1712345679,
          time_to_first_token: 0.45
        },
        error: { type: "RateLimitError", message: "Too many requests", status_code: 429 }
      },
      {
        id: "bt-err-with-reply-ttft",
        span_attributes: { type: "llm" },
        input: [{ role: "user", content: "Hello" }],
        output: { role: "assistant", content: "Partial reply" },
        metrics: {
          start: 1712345678,
          end: 1712345679,
          time_to_first_token: 0.25
        },
        error: "stream interrupted"
      }
    ])

    expect(errorBatch.calls).toHaveLength(2)
    expect(errorBatch.dropped).toEqual(IngestCall.emptyDroppedCounts())

    const errNoReply = errorBatch.calls[0]!

    expect(isIngestedCall(errNoReply)).toBe(true)
    expect(errNoReply.reply).toBeUndefined()
    expect(errNoReply.recorded.firstTokenMs).toBeUndefined()
    expect(errNoReply.recorded.call.error).toEqual({
      type: "RateLimitError",
      message: "Too many requests",
      status_code: 429
    })

    const errWithReply = errorBatch.calls[1]!

    expect(isIngestedCall(errWithReply)).toBe(true)
    expect(errWithReply.reply).toEqual({ role: "assistant", content: "Partial reply" })
    expect(errWithReply.recorded.firstTokenMs).toBe(250)
    expect(errWithReply.recorded.call.error).toEqual({ type: "error", message: "stream interrupted" })
  })

  it("accepts vendor tool calls omitting id and function.arguments without inferring tool name from empty ids", () => {
    const omittedToolCallBatch = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-omitted-tool-fields",
        span_attributes: { type: "llm" },
        input: [
          { role: "user", content: "Ping" },
          {
            role: "assistant",
            tool_calls: [{ function: { name: "ping" } }]
          },
          { role: "tool", content: "pong" }
        ],
        output: "Done."
      }
    ])

    expect(omittedToolCallBatch.calls).toHaveLength(1)
    expect(omittedToolCallBatch.dropped).toEqual(IngestCall.emptyDroppedCounts())

    const call = omittedToolCallBatch.calls[0]!

    expect(isIngestedCall(call)).toBe(true)
    expect(call.messages).toEqual([
      { role: "user", content: "Ping" },
      { role: "assistant", tool_calls: [{ id: "", type: "function", name: "ping", arguments: "{}" }] },
      { role: "tool", tool_call_id: "", content: "pong" }
    ])
    expect(call.reply).toEqual({ role: "assistant", content: "Done." })
  })
})

describe("LangfuseExport", () => {
  it("extracts an observations_v2 GENERATION row with space-separated UTC timestamps, mutually-exclusive usage, cost_details, tools, and session", () => {
    const batch = Ingest.extractRows("langfuse_export", [
      {
        id: "obs-gen-1",
        trace_id: "trace-lf-1",
        type: "GENERATION",
        name: "answer-question",
        input: JSON.stringify([
          { role: "system", content: "Be helpful." },
          { role: "user", content: "Summarize this." }
        ]),
        output: JSON.stringify({ role: "assistant", content: "Summary." }),
        provided_model_name: "claude-sonnet-4-6",
        model: "claude-sonnet-4-6-internal",
        model_parameters: JSON.stringify({
          temperature: "0.3",
          max_tokens: "1024",
          reasoning_effort: "high"
        }),
        usage_details: JSON.stringify({
          input: 200,
          cache_creation_input_tokens: 50,
          input_cache_read: 800,
          output: 90,
          output_reasoning: 30
        }),
        cost_details: JSON.stringify({
          input: 0.001,
          output: 0.002,
          total: 0.003
        }),
        total_cost: "0.003",
        start_time: "2026-04-02 12:34:56.100000",
        completion_start_time: "2026-04-02 12:34:56.550000",
        end_time: "2026-04-02 12:34:58.100000",
        session_id: "lf_session_98765",
        user_id: "cust_42",
        tool_definitions: {
          search_docs: JSON.stringify({
            type: "function",
            function: {
              description: "Search internal docs",
              parameters: { type: "object", properties: { query: { type: "string" } } }
            }
          })
        },
        tags: JSON.stringify(["tier:enterprise", "v2"]),
        level: "DEFAULT",
        status_message: null,
        metadata: { source: "prod" }
      }
    ])

    expect(batch.calls).toHaveLength(1)
    expect(batch.dropped).toEqual(IngestCall.emptyDroppedCounts())

    const call = batch.calls[0]!

    expect(isIngestedCall(call)).toBe(true)
    expect(call.dialect).toBe("langfuse_export")
    expect(call.externalSpanId).toBe("obs-gen-1")
    expect(call.session).toBe("lf_session_98765")
    expect(call.traceKey).toBe("lf_session_98765")
    expect(call.endUser).toBe("cust_42")
    expect(call.model).toBe("claude-sonnet-4-6")
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools).toHaveLength(1)
    expect(call.tools[0]?.name).toBe("search_docs")
    expect(call.recorded.call.endpoint).toBe("otlp")
    expect(call.recorded.call.finish_reason).toBe("stop")
    expect(call.recorded.call.sampling).toEqual({
      temperature: 0.3,
      max_tokens: 1024,
      reasoning_effort: "high"
    })
    expect(call.recorded.call.usage).toEqual({
      prompt_tokens: 250,
      completion_tokens: 120,
      cached_input_tokens: 800,
      reasoning_tokens: 30,
      cost: 0.003
    })
    expect(call.at).toBe(Date.parse("2026-04-02T12:34:56.100Z"))
    expect(call.recorded.call.time).toEqual({
      start: Date.parse("2026-04-02T12:34:56.100Z") / 1000,
      end: Date.parse("2026-04-02T12:34:58.100Z") / 1000
    })
    expect(call.recorded.firstTokenMs).toBe(450)
    expect(call.labels).toEqual({ tier: "enterprise", v2: "" })
  })

  it("drops non-GENERATION Langfuse rows and rows without an id as not_llm_span", () => {
    const types = ["SPAN", "EVENT", "AGENT", "TOOL"]

    const batch = Ingest.extractRows("langfuse_export", [
      ...types.map((type) => ({
        id: `obs-${type}`,
        trace_id: "trace-1",
        type,
        input: "hi",
        output: "bye"
      })),
      {
        id: "",
        trace_id: "trace-1",
        type: "GENERATION",
        input: "hi"
      }
    ])

    expect(batch.calls).toHaveLength(0)
    expect(batch.dropped.not_llm_span).toBe(types.length + 1)

    const nonObject = Ingest.extractRows("langfuse_export", [null, 42])

    expect(nonObject.calls).toHaveLength(0)
    expect(nonObject.dropped.malformed_messages).toBe(2)
  })

  it("omits usage.cost when cost_details is absent or empty even if total_cost is 0 or stringified, and sums cost_details without total", () => {
    const batch = Ingest.extractRows("langfuse_export", [
      {
        id: "obs-no-cost",
        trace_id: "trace-no-cost",
        type: "GENERATION",
        input: [{ role: "user", content: "Ping" }],
        output: "Pong",
        model: "gpt-4o-mini",
        usage_details: { input: 10, cache_creation: 5, output: 5 },
        cost_details: {},
        total_cost: "0",
        tool_definitions: {}
      },
      {
        id: "obs-sum-cost",
        trace_id: "trace-sum-cost",
        type: "generation",
        input: { messages: [{ role: "user", content: "Ping" }], tools: [searchTool] },
        output: "Pong",
        usage_details: { input: 10, output: 5 },
        cost_details: { input: 0.0015, output: 0.0025 },
        total_cost: 0
      }
    ])

    expect(batch.calls).toHaveLength(2)

    const noCostCall = batch.calls[0]!

    expect(noCostCall.recorded.call.usage).toEqual({ prompt_tokens: 15, completion_tokens: 5 })
    expect("cost" in (noCostCall.recorded.call.usage ?? {})).toBe(false)
    expect(noCostCall.toolsCaptured).toBe(false)
    expect(noCostCall.model).toBe("gpt-4o-mini")

    const summedCall = batch.calls[1]!

    expect(summedCall.recorded.call.usage?.cost).toBeCloseTo(0.004, 10)
    expect(summedCall.toolsCaptured).toBe(true)
    expect(summedCall.tools).toHaveLength(1)
  })

  it("falls back traceKey to trace_id or id when session_id is missing or invalid, suppresses firstTokenMs on errored rows without a reply, clamps negative TTFT to 0, handles empty JSON output, and maps ERROR level", () => {
    const batch = Ingest.extractRows("langfuse_export", [
      {
        id: "obs-fallback-1",
        trace_id: "trace-fallback-1",
        type: "GENERATION",
        input: "Ask something",
        output: "null",
        session_id: "short",
        start_time: 1775133296500,
        completion_start_time: 1775133296400,
        level: "ERROR",
        status_message: "upstream timeout"
      },
      {
        id: "obs-only-id",
        trace_id: null,
        type: "GENERATION",
        input: "Hello",
        output: "{}",
        level: "WARNING",
        status_message: "slow response"
      },
      {
        id: "obs-neg-ttft",
        trace_id: "trace-neg-ttft",
        type: "GENERATION",
        input: "Hello",
        output: "Hi",
        start_time: 1775133296500,
        completion_start_time: 1775133296400
      }
    ])

    expect(batch.calls).toHaveLength(3)

    const call = batch.calls[0]!

    expect(isIngestedCall(call)).toBe(true)
    expect(call.session).toBeUndefined()
    expect(call.traceKey).toBe("trace-fallback-1")
    expect(call.reply).toBeUndefined()
    expect(call.recorded.firstTokenMs).toBeUndefined()
    expect(call.recorded.call.error).toEqual({ type: "error", message: "upstream timeout" })
    expect(call.recorded.call.finish_reason).toBeNull()

    const noTraceCall = batch.calls[1]!

    expect(noTraceCall.traceKey).toBe("obs-only-id")
    expect(noTraceCall.reply).toBeUndefined()
    expect(noTraceCall.recorded.call.finish_reason).toBeNull()
    expect(noTraceCall.recorded.call.error).toBeUndefined()

    const negTtftCall = batch.calls[2]!

    expect(isIngestedCall(negTtftCall)).toBe(true)
    expect(negTtftCall.recorded.firstTokenMs).toBe(0)
  })

  it("drops GENERATION rows with missing or malformed input content", () => {
    const batch = Ingest.extractRows("langfuse_export", [
      {
        id: "obs-missing",
        trace_id: "trace-missing",
        type: "GENERATION",
        input: JSON.stringify("")
      },
      {
        id: "obs-malformed",
        trace_id: "trace-malformed",
        type: "GENERATION",
        input: { messages: 42 }
      }
    ])

    expect(batch.calls).toHaveLength(0)
    expect(batch.dropped.missing_content).toBe(1)
    expect(batch.dropped.malformed_messages).toBe(1)
  })

  it("strips traceback from Braintrust error objects, normalizes long trace keys, guards TTFT overflow, and parses naive T-timestamps as UTC", () => {
    const btBatch = Ingest.extractRows("braintrust_export", [
      {
        id: "bt-edge-1",
        root_span_id: "r".repeat(300),
        span_attributes: { type: "llm" },
        input: "Hello",
        error: { type: "RuntimeError", traceback: "Traceback (most recent call last): secret" },
        metrics: { time_to_first_token: 1e308, prompt_tokens: 1e20, completion_tokens: 10 }
      }
    ])

    expect(btBatch.calls).toHaveLength(1)

    const btCall = btBatch.calls[0]!

    expect(isIngestedCall(btCall)).toBe(true)
    expect(btCall.traceKey).toHaveLength(32)
    expect(btCall.recorded.firstTokenMs).toBeUndefined()
    expect(btCall.recorded.call.error).toEqual({ type: "RuntimeError", message: "" })
    expect(btCall.recorded.call.usage).toBeUndefined()

    const lfBatch = Ingest.extractRows("langfuse_export", [
      {
        id: "lf-edge-1",
        trace_id: "t".repeat(300),
        type: "GENERATION",
        input: "Hello",
        output: "World",
        start_time: "2026-04-02T12:34:56.100000",
        model_parameters: { stop: "123", temperature: "0.5" }
      }
    ])

    expect(lfBatch.calls).toHaveLength(1)

    const lfCall = lfBatch.calls[0]!

    expect(isIngestedCall(lfCall)).toBe(true)
    expect(lfCall.traceKey).toHaveLength(32)
    expect(lfCall.at).toBe(Date.parse("2026-04-02T12:34:56.100Z"))
    expect(lfCall.recorded.call.sampling).toEqual({ stop: "123", temperature: 0.5 })
  })

  it("handles null-string tags, JSON response_format, untyped function tool definitions, explicit empty tool arrays, and output-only rows", () => {
    const batch = Ingest.extractRows("langfuse_export", [
      {
        id: "obs-untyped-tool",
        trace_id: "trace-untyped",
        type: "GENERATION",
        input: "Lookup record",
        output: "Found it",
        tags: "null",
        model_parameters: {
          response_format: "{\"type\":\"json_object\"}"
        },
        tool_definitions: {
          lookup_entry: { function: { name: "lookup", parameters: {} } }
        },
        start_time: 1775133296100000,
        completion_start_time: 1775133296350000
      },
      {
        id: "obs-empty-tools-array",
        trace_id: "trace-empty-tools",
        type: "GENERATION",
        input: "No tools",
        output: "Ok",
        tool_definitions: []
      },
      {
        id: "obs-output-only",
        trace_id: "trace-output-only",
        type: "GENERATION",
        input: "null",
        output: "Standalone Langfuse answer"
      }
    ])

    expect(batch.calls).toHaveLength(3)
    expect(batch.dropped).toEqual(IngestCall.emptyDroppedCounts())

    const toolCall = batch.calls[0]!

    expect(isIngestedCall(toolCall)).toBe(true)
    expect(toolCall.labels).toBeUndefined()
    expect(toolCall.recorded.call.sampling).toEqual({ response_format: { type: "json_object" } })
    expect(toolCall.toolsCaptured).toBe(true)
    expect(toolCall.tools).toEqual([
      { type: "function", name: "lookup", description: "", parameters: {} }
    ])
    expect(toolCall.recorded.firstTokenMs).toBe(250)

    const emptyToolsCall = batch.calls[1]!

    expect(emptyToolsCall.toolsCaptured).toBe(true)
    expect(emptyToolsCall.tools).toEqual([])

    const outputOnlyCall = batch.calls[2]!

    expect(isIngestedCall(outputOnlyCall)).toBe(true)
    expect(outputOnlyCall.messages).toEqual([])
    expect(outputOnlyCall.reply).toEqual({ role: "assistant", content: "Standalone Langfuse answer" })
    expect(outputOnlyCall.recorded.call.finish_reason).toBe("stop")
  })

  it("drops langfuseMedia image sentinels in user and system prompts as unsupported_content and normalizes raw OpenAI nested usage_details alongside exclusive Langfuse usage_details", () => {
    const mediaBatch = Ingest.extractRows("langfuse_export", [
      {
        id: "obs-media-sentinel",
        trace_id: "trace-media",
        type: "GENERATION",
        input: [
          {
            role: "user",
            content: [
              { type: "text", text: "What is in this screenshot?" },
              {
                type: "image_url",
                image_url: {
                  url: "@@@langfuseMedia:type=image/png|id=abc123|source=bytes@@@"
                }
              }
            ]
          }
        ],
        output: "A chart."
      }
    ])

    expect(mediaBatch.calls).toHaveLength(0)
    expect(mediaBatch.dropped.unsupported_content).toBe(1)

    const systemMediaBatch = Ingest.extractRows("langfuse_export", [
      {
        id: "obs-system-media-sentinel",
        trace_id: "trace-system-media",
        type: "GENERATION",
        input: {
          system: [
            {
              type: "image",
              source: {
                type: "url",
                url: "@@@langfuseMedia:type=image/png|id=sys-exp|source=bytes@@@"
              }
            }
          ],
          messages: [{ role: "user", content: "What is this?" }]
        },
        output: "A chart."
      }
    ])

    expect(systemMediaBatch.calls).toHaveLength(0)
    expect(systemMediaBatch.dropped.unsupported_content).toBe(1)

    const usageBatch = Ingest.extractRows("langfuse_export", [
      {
        id: "obs-raw-openai-usage",
        trace_id: "trace-raw-openai",
        type: "GENERATION",
        input: [{ role: "user", content: "Solve this." }],
        output: { role: "assistant", content: "42" },
        usage_details: {
          prompt_tokens: 1000,
          completion_tokens: 200,
          prompt_tokens_details: { cached_tokens: 400 },
          completion_tokens_details: { reasoning_tokens: 50 }
        }
      },
      {
        id: "obs-normalized-usage",
        trace_id: "trace-normalized",
        type: "GENERATION",
        input: [{ role: "user", content: "Solve this." }],
        output: { role: "assistant", content: "42" },
        usage_details: {
          input: 600,
          input_cache_read: 400,
          output: 150,
          output_reasoning: 50
        }
      }
    ])

    expect(usageBatch.calls).toHaveLength(2)
    expect(usageBatch.dropped).toEqual(IngestCall.emptyDroppedCounts())

    const rawOpenAiCall = usageBatch.calls[0]!

    expect(isIngestedCall(rawOpenAiCall)).toBe(true)
    expect(rawOpenAiCall.recorded.call.usage).toEqual({
      prompt_tokens: 600,
      completion_tokens: 200,
      cached_input_tokens: 400,
      reasoning_tokens: 50
    })

    const normalizedCall = usageBatch.calls[1]!

    expect(isIngestedCall(normalizedCall)).toBe(true)
    expect(normalizedCall.recorded.call.usage).toEqual({
      prompt_tokens: 600,
      completion_tokens: 200,
      cached_input_tokens: 400,
      reasoning_tokens: 50
    })
  })
})
