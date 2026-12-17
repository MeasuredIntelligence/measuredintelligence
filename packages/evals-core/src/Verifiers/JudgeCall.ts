/**
 * Mirror of the record verifiers' `Trace.record_judge_call` (`verifiers/v1/trace.py:696-717`) appends to a
 * trace's `info["judge_calls"]`: the request `Judge.complete` sends (`judge.py:163-221`) and its `JudgeResponse`
 * (`judge.py:76`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { Option, Schema } from "effect"
import { ScorerName } from "../Ids.ts"
import * as Message from "../internal/verifiersMessage.ts"
import { Usage } from "../internal/verifiersUsage.ts"
import * as Wire from "../Wire.ts"

const JudgeRequest = Schema.Record(Schema.String, Schema.Json).annotate({
  identifier: "JudgeRequest",
  description:
    "What the judge asked, as it recorded it. Measured Intelligence's judges record `model`, the judge's catalog model, " +
    "and `messages`, the messages it sent, each image it was sent recorded in place by digest, not as the image: its " +
    "URL is `omitted:` followed by the digest of the image's URL in the trace."
})

const JudgeResponse = Schema.Struct({
  message: Message.Assistant,
  parsed: Schema.NullOr(Schema.Json),
  usage: Schema.NullOr(Usage)
}).annotate({ identifier: "JudgeResponse" })

export const JudgeCall = Schema.Struct({
  name: ScorerName,
  request: JudgeRequest,
  response: JudgeResponse
}).annotate({ identifier: "JudgeCall" })

export type JudgeCall = typeof JudgeCall.Type

export const usage = (response: Pick<JudgeCall["response"], "usage">): Option.Option<Usage> =>
  Option.map(Option.fromNullOr(response.usage), (reported) =>
    Wire.compact<Usage>({
      prompt_tokens: reported.prompt_tokens,
      completion_tokens: reported.completion_tokens,
      cached_input_tokens: reported.cached_input_tokens ?? undefined,
      reasoning_tokens: reported.reasoning_tokens ?? undefined,
      cost: reported.cost ?? undefined
    }))
