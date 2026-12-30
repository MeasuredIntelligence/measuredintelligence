import { describe, expect, it } from "@effect/vitest"
import { Ingest, Otlp } from "@measuredintelligence/ingest-core"
import { IngestCall } from "@measuredintelligence/ingest-core/schemas"
import { Option, Predicate, Result, Schema } from "effect"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const FIXTURES_ROOT = join(import.meta.dirname, "fixtures", "captured")

const isIngestedCall = Schema.is(IngestCall.IngestedCall)

const decodePb = (relativePath: string): Ingest.ExtractedBatch => {
  const bytes = readFileSync(join(FIXTURES_ROOT, relativePath))
  const decoded = Otlp.decodeProtobuf(bytes)

  expect(Result.isSuccess(decoded), `decodeProtobuf failed for ${relativePath}`).toBe(true)

  const batch = Ingest.extractOtlp(Result.getOrThrow(decoded))

  for (const call of batch.calls) {
    expect(isIngestedCall(call), `schema validation failed for ${relativePath}`).toBe(true)
  }

  return batch
}

const decodeBraintrustRows = (): Ingest.ExtractedBatch => {
  const raw = readFileSync(join(FIXTURES_ROOT, "braintrust/braintrust-rows.json"), "utf8")
  const rows: ReadonlyArray<Schema.Json> = JSON.parse(raw)
  const batch = Ingest.extractRows("braintrust_export", rows)

  for (const call of batch.calls) {
    expect(isIngestedCall(call)).toBe(true)
  }

  return batch
}

const assertWeatherToolCall = (call: IngestCall.IngestedCall, expectToolDef: boolean): void => {
  expect(call.recorded.call.finish_reason).toBe("tool_calls")
  expect(call.reply?.tool_calls).toHaveLength(1)

  const tc = call.reply!.tool_calls![0]!
  expect(tc.name).toBe("get_weather")
  expect(JSON.parse(tc.arguments)).toEqual({ city: "Paris" })

  if (expectToolDef) {
    expect(call.toolsCaptured).toBe(true)
    expect(call.tools.map((t) => t.name)).toEqual(["get_weather"])
  }
}

const assertWeatherToolResultTurn = (call: IngestCall.IngestedCall): void => {
  expect(call.recorded.call.finish_reason).toBe("stop")
  expect(call.reply?.content).toBe("It is 18°C and sunny in Paris.")

  const toolMsg = call.messages.find((m) => m.role === "tool")
  expect(toolMsg).toBeDefined()

  if (toolMsg?.role === "tool") {
    expect(toolMsg.name).toBe("get_weather")
    expect(Predicate.isString(toolMsg.content) ? toolMsg.content : "").toContain("18")
  }
}

const FULL_USAGE_CHAT_CASES = [
  { path: "gen_ai/pydantic-ai-chat.pb", dialect: "gen_ai", hasCost: true },
  { path: "openinference/openai-chat.pb", dialect: "openinference", hasCost: false },
  { path: "openllmetry/openai-chat.pb", dialect: "gen_ai", hasCost: false },
  { path: "openllmetry/langsmith-chat.pb", dialect: "openllmetry", hasCost: false },
  { path: "langfuse/chat.pb", dialect: "langfuse", hasCost: false },
  { path: "braintrust/chat.pb", dialect: "braintrust", hasCost: false },
  { path: "vercel_ai/chat.pb", dialect: "vercel_ai", hasCost: false },
  { path: "vercel_ai/v7_legacy_chat.pb", dialect: "vercel_ai", hasCost: false }
] as const

const PARTIAL_USAGE_CHAT_CASES = [
  {
    path: "openinference/anthropic-chat.pb",
    dialect: "openinference",
    usage: { prompt_tokens: 40, completion_tokens: 35, cached_input_tokens: 80 }
  },
  {
    path: "openllmetry/anthropic-chat.pb",
    dialect: "gen_ai",
    usage: { prompt_tokens: 40, completion_tokens: 35, cached_input_tokens: 80 }
  },
  {
    path: "gen_ai/openai-v2-chat.pb",
    dialect: "gen_ai",
    usage: { prompt_tokens: 120, completion_tokens: 35 }
  },
  {
    path: "vercel_ai/v7_otel_chat.pb",
    dialect: "gen_ai",
    usage: { prompt_tokens: 40, completion_tokens: 35, cached_input_tokens: 80 }
  }
] as const

const TOOL_LOOP_CASES = [
  { path: "gen_ai/pydantic-ai-tool_loop.pb", dialect: "gen_ai", expectTools: true, expectEnvLabel: false },
  { path: "gen_ai/openai-v2-tool_loop.pb", dialect: "gen_ai", expectTools: false, expectEnvLabel: false },
  { path: "openinference/openai-tool_loop.pb", dialect: "openinference", expectTools: true, expectEnvLabel: true },
  {
    path: "openinference/anthropic-tool_loop.pb",
    dialect: "openinference",
    expectTools: true,
    expectEnvLabel: true
  },
  { path: "openllmetry/openai-tool_loop.pb", dialect: "gen_ai", expectTools: true, expectEnvLabel: false },
  { path: "openllmetry/anthropic-tool_loop.pb", dialect: "gen_ai", expectTools: true, expectEnvLabel: false },
  { path: "openllmetry/langsmith-tool_loop.pb", dialect: "openllmetry", expectTools: true, expectEnvLabel: false },
  { path: "langfuse/tool_loop.pb", dialect: "langfuse", expectTools: true, expectEnvLabel: true },
  { path: "braintrust/tool_loop.pb", dialect: "braintrust", expectTools: true, expectEnvLabel: true },
  { path: "vercel_ai/tool_loop.pb", dialect: "vercel_ai", expectTools: true, expectEnvLabel: true },
  { path: "vercel_ai/v7_legacy_tool_loop.pb", dialect: "vercel_ai", expectTools: true, expectEnvLabel: true },
  { path: "vercel_ai/v7_otel_tool_loop.pb", dialect: "gen_ai", expectTools: true, expectEnvLabel: true }
] as const

const INLINE_IMAGE_PATHS = [
  "gen_ai/pydantic-ai-multimodal.pb",
  "openinference/openai-multimodal.pb",
  "openinference/anthropic-multimodal.pb",
  "openllmetry/openai-multimodal.pb",
  "braintrust/multimodal.pb",
  "vercel_ai/multimodal.pb",
  "vercel_ai/v7_legacy_multimodal.pb",
  "vercel_ai/v7_otel_multimodal.pb"
] as const

const STREAM_CASES = [
  {
    path: "vercel_ai/stream.pb",
    dialect: "vercel_ai",
    usage: { prompt_tokens: 40, completion_tokens: 35, cached_input_tokens: 80, reasoning_tokens: 10 }
  },
  {
    path: "vercel_ai/v7_legacy_stream.pb",
    dialect: "vercel_ai",
    usage: { prompt_tokens: 40, completion_tokens: 35, cached_input_tokens: 80, reasoning_tokens: 10 }
  },
  {
    path: "vercel_ai/v7_otel_stream.pb",
    dialect: "gen_ai",
    usage: { prompt_tokens: 40, completion_tokens: 35, cached_input_tokens: 80 }
  }
] as const

const ERROR_CASES = [
  { path: "gen_ai/openai-v2-error.pb", expectedType: "RateLimitError", expectedStatus: undefined },
  { path: "openinference/openai-error.pb", expectedType: "openai.RateLimitError", expectedStatus: undefined },
  { path: "openinference/anthropic-error.pb", expectedType: "anthropic.RateLimitError", expectedStatus: undefined },
  { path: "openllmetry/openai-error.pb", expectedType: "RateLimitError", expectedStatus: undefined },
  { path: "langfuse/error.pb", expectedType: "error", expectedStatus: undefined },
  { path: "braintrust/error.pb", expectedType: "error", expectedStatus: undefined },
  { path: "vercel_ai/error.pb", expectedType: "AI_APICallError", expectedStatus: undefined },
  { path: "vercel_ai/v7_legacy_error.pb", expectedType: "AI_APICallError", expectedStatus: undefined },
  { path: "vercel_ai/v7_otel_error.pb", expectedType: "AI_APICallError", expectedStatus: 429 }
] as const

const EXTRA_COVERED_PB_PATHS = [
  "gen_ai/openai-v2-multimodal.pb",
  "gen_ai/pydantic-ai-error.pb",
  "langfuse/multimodal.pb"
] as const

describe("Real-SDK captured OTLP & export fixtures", () => {
  it("covers every captured .pb fixture on disk with zero local path leaks", () => {
    const onDisk: Array<string> = []

    for (const dir of readdirSync(FIXTURES_ROOT).toSorted()) {
      for (const file of readdirSync(join(FIXTURES_ROOT, dir)).toSorted()) {
        const rel = `${dir}/${file}`
        const buf = readFileSync(join(FIXTURES_ROOT, rel))
        const text = buf.toString("latin1")

        expect(text, `local user path leak in ${rel}`).not.toContain("/Users/")
        expect(text, `local home path leak in ${rel}`).not.toContain("/home/")

        if (file.endsWith(".pb")) onDisk.push(rel)
      }
    }

    const covered = [
      ...FULL_USAGE_CHAT_CASES.map((c) => c.path),
      ...PARTIAL_USAGE_CHAT_CASES.map((c) => c.path),
      ...TOOL_LOOP_CASES.map((c) => c.path),
      ...INLINE_IMAGE_PATHS,
      ...STREAM_CASES.map((c) => c.path),
      ...ERROR_CASES.map((c) => c.path),
      ...EXTRA_COVERED_PB_PATHS
    ].toSorted()

    expect(covered).toEqual(onDisk.toSorted())
  })

  describe("Cross-adapter equivalence: simple chat (messages, reply, finish_reason, sampling, usage)", () => {
    it.each(FULL_USAGE_CHAT_CASES)(
      "$path normalizes to identical canonical messages, reply, sampling, and non-cached usage",
      ({ dialect, hasCost, path }) => {
        const batch = decodePb(path)

        expect(batch.calls).toHaveLength(1)

        const call = batch.calls[0]!

        expect(call.dialect).toBe(dialect)
        expect(call.messages).toEqual([
          { role: "system", content: "You are a concise assistant." },
          { role: "user", content: "What is the capital of France?" }
        ])
        expect(call.reply).toEqual({ role: "assistant", content: "The capital of France is Paris." })
        expect(call.recorded.call.finish_reason).toBe("stop")
        expect(call.recorded.call.sampling?.temperature).toBe(0.2)
        expect(call.recorded.call.sampling?.max_tokens).toBe(256)

        const expectedUsage = hasCost
          ? { prompt_tokens: 40, completion_tokens: 35, cached_input_tokens: 80, reasoning_tokens: 10, cost: 0.00055 }
          : { prompt_tokens: 40, completion_tokens: 35, cached_input_tokens: 80, reasoning_tokens: 10 }

        expect(call.recorded.call.usage).toEqual(expectedUsage)
      }
    )

    it.each(PARTIAL_USAGE_CHAT_CASES)(
      "$path matches canonical chat with provider-emitted usage fields",
      ({ dialect, path, usage }) => {
        const batch = decodePb(path)

        expect(batch.calls).toHaveLength(1)

        const call = batch.calls[0]!

        expect(call.dialect).toBe(dialect)
        expect(call.messages).toEqual([
          { role: "system", content: "You are a concise assistant." },
          { role: "user", content: "What is the capital of France?" }
        ])
        expect(call.reply).toEqual({ role: "assistant", content: "The capital of France is Paris." })
        expect(call.recorded.call.finish_reason).toBe("stop")
        expect(call.recorded.call.sampling?.max_tokens).toBe(256)
        expect(call.recorded.call.usage).toEqual(usage)
      }
    )

    it("propagates Vercel AI v7 OTel root runtime context and extracts Braintrust /logs3 chat row", () => {
      const vercelV7Otel = decodePb("vercel_ai/v7_otel_chat.pb").calls[0]!

      // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: IngestSessionVia literal read by OTLP ingest consumers
      expect(vercelV7Otel.session).toEqual({ id: "sess_capture_1", via: "session_id" })
      expect(vercelV7Otel.endUser).toBe("user_capture_1")
      expect(vercelV7Otel.labels).toEqual({ env: "prod" })

      const btRowsChat = decodeBraintrustRows().calls[0]!

      expect(btRowsChat.dialect).toBe("braintrust_export")
      expect(btRowsChat.messages).toEqual([
        { role: "system", content: "You are a concise assistant." },
        { role: "user", content: "What is the capital of France?" }
      ])
      expect(btRowsChat.reply).toEqual({ role: "assistant", content: "The capital of France is Paris." })
      expect(btRowsChat.recorded.call.finish_reason).toBe("stop")
      expect(btRowsChat.recorded.call.sampling?.max_tokens).toBe(256)
      expect(btRowsChat.recorded.call.usage).toEqual({
        prompt_tokens: 40,
        completion_tokens: 35,
        cached_input_tokens: 80,
        reasoning_tokens: 10
      })
    })
  })

  describe("Cross-adapter equivalence: 2-turn tool loop & context propagation", () => {
    it.each(TOOL_LOOP_CASES)(
      "$path extracts 2-turn weather tool loop with session and endUser",
      ({ dialect, expectEnvLabel, expectTools, path }) => {
        const batch = decodePb(path)

        expect(batch.calls).toHaveLength(2)

        const [turn1, turn2] = [batch.calls[0]!, batch.calls[1]!]

        expect(turn1.dialect).toBe(dialect)
        expect(turn2.dialect).toBe(dialect)
        assertWeatherToolCall(turn1, expectTools)
        assertWeatherToolResultTurn(turn2)

        for (const call of [turn1, turn2]) {
          expect(call.session?.id).toBe("sess_capture_1")
          expect(call.endUser).toBe("user_capture_1")

          if (expectEnvLabel) expect(call.labels).toEqual({ env: "prod" })
        }
      }
    )

    it("extracts the 2-turn weather tool loop from real Braintrust /logs3 rows", () => {
      const batch = decodeBraintrustRows()
      const [, turn1, turn2] = batch.calls

      assertWeatherToolCall(turn1!, true)
      assertWeatherToolResultTurn(turn2!)
      // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: IngestSessionVia literal read by OTLP ingest consumers
      expect(turn1!.session).toEqual({ id: "sess_capture_1", via: "session_id" })
      expect(turn1!.endUser).toBe("user_capture_1")
      expect(turn1!.labels).toEqual({ env: "prod" })
    })
  })

  describe("Multimodal images & out-of-band media hygiene", () => {
    it.each(INLINE_IMAGE_PATHS)(
      "$path preserves data:image/png;base64,iVBORw0KGgo= without double-prefixing",
      (path) => {
        const batch = decodePb(path)

        expect(batch.calls).toHaveLength(1)

        const call = batch.calls[0]!
        const userMsg = call.messages[0]!

        expect(userMsg.role).toBe("user")
        expect(Array.isArray(userMsg.content)).toBe(true)

        if (Array.isArray(userMsg.content)) {
          expect(userMsg.content).toEqual([
            { type: "text", text: "Describe this pixel." },
            { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }
          ])
        }

        expect(call.reply).toEqual({ role: "assistant", content: "A single transparent pixel." })
      }
    )

    it("handles openai-v2 empty multimodal parts without dropping the reply", () => {
      const batch = decodePb("gen_ai/openai-v2-multimodal.pb")

      expect(batch.calls).toHaveLength(1)

      const call = batch.calls[0]!

      expect(call.dialect).toBe("gen_ai")
      expect(call.messages).toEqual([{ role: "user", content: "" }])
      expect(call.reply).toEqual({ role: "assistant", content: "A single transparent pixel." })
      expect(call.recorded.call.usage).toEqual({ prompt_tokens: 60, completion_tokens: 8 })
    })

    it("rejects out-of-band Langfuse media sentinels and Braintrust attachments as unsupported_content", () => {
      const langfuseBatch = decodePb("langfuse/multimodal.pb")
      expect(langfuseBatch.calls).toEqual([])
      expect(langfuseBatch.dropped.unsupported_content).toBe(1)

      const btRowsBatch = decodeBraintrustRows()
      expect(btRowsBatch.dropped.unsupported_content).toBe(1)
    })
  })

  describe("Streaming TTFT & content parity", () => {
    it.each(STREAM_CASES)(
      "$path extracts canonical chat fields, context, usage, and positive firstTokenMs",
      ({ dialect, path, usage }) => {
        const batch = decodePb(path)

        expect(batch.calls).toHaveLength(1)

        const call = batch.calls[0]!

        expect(call.dialect).toBe(dialect)
        expect(call.messages).toEqual([
          { role: "system", content: "You are a concise assistant." },
          { role: "user", content: "What is the capital of France?" }
        ])
        expect(call.reply).toEqual({ role: "assistant", content: "The capital of France is Paris." })
        expect(call.recorded.call.finish_reason).toBe("stop")
        expect(call.recorded.call.sampling?.temperature).toBe(0.2)
        expect(call.recorded.call.sampling?.max_tokens).toBe(256)
        expect(call.recorded.call.usage).toEqual(usage)
        // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: IngestSessionVia literal read by OTLP ingest consumers
        expect(call.session).toEqual({ id: "sess_capture_1", via: "session_id" })
        expect(call.endUser).toBe("user_capture_1")
        expect(call.labels).toEqual({ env: "prod" })
        expect(Option.getOrElse(Option.fromUndefinedOr(call.recorded.firstTokenMs), () => -1)).toBeGreaterThan(0)
      }
    )
  })

  describe("Errors & traceback privacy", () => {
    it.each(ERROR_CASES)(
      "$path extracts error cleanly without reply, bogus TTFT, or traceback leakage",
      ({ expectedStatus, expectedType, path }) => {
        const batch = decodePb(path)

        expect(batch.calls).toHaveLength(1)

        const call = batch.calls[0]!
        const err = call.recorded.call.error

        expect(call.model).toBeDefined()
        expect(call.reply).toBeUndefined()
        expect(call.recorded.call.finish_reason).toBeNull()
        expect(call.recorded.firstTokenMs).toBeUndefined()
        expect(err).toBeDefined()
        expect(err?.type).toBe(expectedType)
        expect(err?.status_code).toBe(expectedStatus)
        expect(err?.traceback).toBeUndefined()
        expect(Predicate.isString(err?.message) && err.message.length > 0).toBe(true)
        expect(err?.message).not.toContain("Traceback")
      }
    )

    it("drops contentless pydantic-ai failed chat span as missing_content and parent invoke_agent as not_llm_span", () => {
      const batch = decodePb("gen_ai/pydantic-ai-error.pb")

      expect(batch.calls).toEqual([])
      expect(batch.dropped).toEqual({
        not_llm_span: 1,
        missing_content: 1,
        malformed_messages: 0,
        unsupported_content: 0,
        malformed_tool_arguments: 0
      })
    })

    it("handles Braintrust /logs3 error row cleanly without bogus TTFT", () => {
      const batch = decodeBraintrustRows()
      const errCall = batch.calls[3]!

      expect(errCall.reply).toBeUndefined()
      expect(errCall.recorded.call.finish_reason).toBeNull()
      expect(errCall.recorded.firstTokenMs).toBeUndefined()
      expect(errCall.recorded.call.error).toEqual({
        type: "error",
        message: "Error code: 429 - Rate limit exceeded for org"
      })
    })
  })
})
