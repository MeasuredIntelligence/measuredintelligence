/**
 * {@link fromOpenai} ports `Usage.from_openai` (`verifiers/v1/types.py:135-150`), and {@link fromAnthropic} the
 * Anthropic dialect's reading of a message's usage (`verifiers/v1/dialects/anthropic.py:313-328`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import type * as ChatCompletions from "../Inference/ChatCompletions.ts"
import type * as Messages from "../Inference/Messages.ts"
import type { Usage } from "../internal/verifiersUsage.ts"
import * as Wire from "../Wire.ts"

export * from "../internal/verifiersUsage.ts"

export const fromOpenai = (usage: ChatCompletions.Usage): Usage => {
  const cached = usage.prompt_tokens_details?.cached_tokens ?? undefined
  const reasoning = usage.completion_tokens_details?.reasoning_tokens ?? undefined

  return Wire.compact<Usage>({
    prompt_tokens: usage.prompt_tokens - (cached ?? 0),
    completion_tokens: usage.completion_tokens,
    cached_input_tokens: cached,
    reasoning_tokens: reasoning,
    cost: usage.cost ?? undefined
  })
}

export const fromAnthropic = (usage: Messages.Usage): Usage =>
  Wire.compact<Usage>({
    prompt_tokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0),
    completion_tokens: usage.output_tokens,
    cached_input_tokens: usage.cache_read_input_tokens ?? undefined,
    reasoning_tokens: usage.output_tokens_details?.thinking_tokens ?? undefined,
    cost: usage.cost ?? undefined
  })
