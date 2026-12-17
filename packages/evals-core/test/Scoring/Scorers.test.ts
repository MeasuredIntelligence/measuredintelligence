import { describe, expect, it } from "@effect/vitest"
import {
  type ClientRequest,
  Criterion,
  Ids,
  JudgeCall,
  JudgeConfig,
  type Message,
  ReplayEnv,
  ReplayTask,
  Score,
  Scorers,
  type TaskData,
  Tool,
  type Trace,
  type Trajectory,
  TrialSink,
  Verifiers,
  Wire
} from "@measuredintelligence/evals-core"
import { buildMessages } from "@measuredintelligence/evals-core/fixtures/verifiers/buildMessages"
import { criteria as verifiersCriteria } from "@measuredintelligence/evals-core/fixtures/verifiers/criteria"
import { judgeCalls as recordedCalls } from "@measuredintelligence/evals-core/fixtures/verifiers/judgeCalls"
import { message } from "@measuredintelligence/evals-core/fixtures/verifiers/messageHashes"
import { ModelClient as TestModelClient } from "@measuredintelligence/evals-core/testing"
import { Array as Arr, Effect, Exit, Latch, Layer, Predicate, Result, Schema } from "effect"
import { SecureRandom } from "effect/crypto"
import { judgePrompts } from "../fixtures/judgePrompts.ts"
import { dataOf } from "./tasks.ts"

const judge = Ids.ModelId.make("dummy/judge")

const assistant = (name: string): Message.Assistant => {
  const fixture = message(name)

  if (fixture.role !== "assistant") throw new Error(`fixture ${name} is not an assistant message`)

  return fixture
}

const request: Message.Message = { role: "user", content: "Where's order 123?" }

const attemptOf = (
  reference: Message.Assistant | undefined,
  reply: Message.Assistant,
  prompt: ReadonlyArray<Message.Message> = [request],
  system?: string
): Trace.Trace => ({
  task: {
    type: "ReplayTask",
    data: Wire.compact<TaskData.TaskData>({ prompt, answer: reference, system_prompt: system })
  },
  agent: { config: {} },
  nodes: [
    ...prompt.map((each, i) => ({ parent: i === 0 ? null : Ids.NodeId.make(i - 1), message: each })),
    { parent: Ids.NodeId.make(prompt.length - 1), message: reply, sampled: true }
  ]
})

const built = (fromBaseline: Schema.Json) =>
  ReplayEnv.taskConfig(Schema.decodeUnknownSync(ReplayEnv.TasksetHelpers)({ fromBaseline }))

const toolCall = assistant("assistant tool call")

const text = assistant("assistant text")

const contentOf = (prompt: { readonly messages: ReadonlyArray<Message.Message> }) => {
  const [only] = prompt.messages

  if (only?.role !== "user" || !Predicate.isString(only.content)) throw new Error("not one user message")

  return only.content
}

const settingsOf = (context: Schema.Json = {}, guidance: string | null = null) =>
  Schema.decodeUnknownSync(Scorers.BaselineSettings)({ turns: {}, guidance, context })

const slot = (content: string, tag: string) => new RegExp(`<${tag}>\\n([^]*)\\n</${tag}>`).exec(content)?.[1]

const closingOf = (content: string) => content.split("\n\n").at(-1) ?? ""

const insertion = (guided: string, unguided: string) => {
  const common = Array.from(unguided, (_, i) => i).find((i) => guided.at(-1 - i) !== unguided.at(-1 - i)) ??
    unguided.length

  const before = unguided.slice(0, unguided.length - common)

  return { before, inserted: guided.slice(before.length, guided.length - common), after: unguided.slice(before.length) }
}

const elided = (shown: string, kept: number) => `${shown.slice(0, kept)}[… ${shown.length - kept} characters elided]`

type Turns = Parameters<typeof Scorers.equivalence.prompt>[0]

const criteriaConfigOf = (
  fields: Schema.JsonObject = {},
  criteria: Schema.Json = [{ name: "dummy", text: "Dummy." }]
) => Schema.decodeUnknownSync(JudgeConfig.JudgeConfig)({ ...fields, criteria })

const blind: Scorers.Sight = { takes: () => false, perCall: 0 }

const renderedText = (...args: Parameters<typeof Scorers.render>) => {
  const { parts } = Scorers.render(...args)

  return parts.map((part) => part.type === "text" ? part.text : "[image]").join("")
}

const judgedBy = (
  config: JudgeConfig.JudgeConfig,
  turns: Turns,
  verdict?: string,
  sight: Scorers.Sight = blind
) => {
  const calls: Array<ClientRequest.Prompt> = []
  const { criteria } = Schema.decodeUnknownSync(Scorers.CriteriaSettings)(config)

  const answer = JSON.stringify(
    Object.fromEntries(criteria.map(({ choices, name }) => [name, { reason: "dummy", verdict: verdict ?? choices[0] }]))
  )

  const judged = Effect.runSync(
    Effect.flatMap(
      Scorers.criteria.configured(config, Ids.ScorerName.make("manners")),
      ({ judge }) =>
        judge(
          turns,
          (verdicts, prompt) => {
            calls.push(prompt)

            return Effect.succeed({
              recorded: Result.getOrThrow(verdicts.read(answer)).recorded,
              calls: [Ids.JudgeCallId.make(`00000000-0000-4000-8000-${String(calls.length).padStart(12, "0")}`)],
              disagreed: false
            })
          },
          1,
          sight
        )
    )
  )

  return { judged, calls }
}

const criteriaPrompt = (turns: Turns, config: JudgeConfig.JudgeConfig) => contentOf(judgedBy(config, turns).calls[0]!)

const callTo = (id: string, name: string, namespace?: string): Message.Assistant => ({
  role: "assistant",
  tool_calls: [Wire.compact<Message.ToolCall>({ id, name: Tool.Name.make(name), arguments: "{}", namespace })]
})

const everyJudge = {
  equivalence: (turns: Parameters<typeof Scorers.equivalence.prompt>[0], context: Schema.Json = {}) =>
    contentOf(Scorers.equivalence.prompt(turns, settingsOf(context)).prompt),
  sensible_step: (turns: Parameters<typeof Scorers.sensibleStep.prompt>[0], context: Schema.Json = {}) =>
    contentOf(Scorers.sensibleStep.prompt(turns, settingsOf(context)).prompt),
  criteria: (turns: Turns, context: Schema.Json = {}) => criteriaPrompt(turns, criteriaConfigOf({ context }))
}

const everyJudgeCut = {
  equivalence: (turns: Turns, context: Schema.Json = {}) => Scorers.equivalence.prompt(turns, settingsOf(context)).cut,
  sensible_step: (turns: Turns, context: Schema.Json = {}) =>
    Scorers.sensibleStep.prompt(turns, settingsOf(context)).cut,
  criteria: (turns: Turns, context: Schema.Json = {}) => judgedBy(criteriaConfigOf({ context }), turns).judged.cut
}

describe("the judges' prompts", () => {
  const turns = { prompt: [request], reference: text, reply: text, tools: [] }

  it("carry a fromBaseline judge's guidance just before its closing question, which names it, and nothing for it without guidance", () => {
    for (const judge of [Scorers.equivalence, Scorers.sensibleStep]) {
      const guided = contentOf(judge.prompt(turns, settingsOf({}, "Dummy {conversation} guidance {accepted}.")).prompt)
      const unguided = contentOf(judge.prompt(turns, settingsOf()).prompt)

      expect(guided).toContain(
        "Where they are more specific than the guidance above, follow them:\n<guidance>\nDummy {conversation} guidance {accepted}.\n</guidance>\n\n"
      )
      expect(guided.indexOf("<guidance>")).toBeGreaterThan(guided.indexOf("</candidate>"))
      expect(guided.split("\n\n").at(-2)).toMatch(/<\/guidance>$/)

      const { after, before, inserted } = insertion(closingOf(guided), closingOf(unguided))

      expect(closingOf(guided).startsWith(before)).toBe(true)
      expect(inserted).toContain("instructions")
      expect(after).toMatch(/^, or "no"/)
      expect(unguided).not.toContain("guidance>")
      expect(unguided).not.toMatch(/\{(guidance|accepted)\}/)
      expect(unguided).not.toMatch(/\n\n\n/)
      expect(guided.replace(/Instructions for this workload[^]*?<\/guidance>\n\n/, "").replace(inserted, "")).toBe(
        unguided
      )
    }
  })

  it("show every judge the system prompt in its own slot, or none, beside the session", () => {
    for (const [name, prompt] of Object.entries(everyJudge)) {
      expect(slot(prompt({ ...turns, system: "dummy system prompt" }), "system"), name).toBe("dummy system prompt")
      expect(slot(prompt(turns), "system"), name).toBe("(none)")
    }
  })

  it("show every judge the system messages the session opens with after the system prompt, whole, wherever its window starts", () => {
    const facts = `dummy facts ${"x".repeat(40)}`
    const later: Message.Message = { role: "system", content: "dummy later notice" }

    const session: ReadonlyArray<Message.Message> = [
      { role: "system", content: facts },
      { role: "system", content: "dummy more facts" },
      request,
      { role: "assistant", content: "dummy answer" },
      later,
      { role: "user", content: "dummy follow-up" }
    ]

    for (const [name, prompt] of Object.entries(everyJudge)) {
      const shown = (system?: string) => prompt({ ...turns, prompt: session, system }, { messages: 1, maxChars: 30 })

      expect(slot(shown("dummy system prompt"), "system"), name).toBe(
        `dummy system prompt\n\n${facts}\n\ndummy more facts`
      )
      expect(slot(shown(), "system"), name).toBe(`${facts}\n\ndummy more facts`)
      expect(slot(shown(), "conversation"), name).not.toContain("facts")
    }
  })

  it("show every judge a system message later in the session as one of its messages, only within the window", () => {
    const session: ReadonlyArray<Message.Message> = [
      { role: "system", content: "dummy facts" },
      request,
      { role: "assistant", content: "dummy answer" },
      { role: "system", content: "dummy later notice" },
      { role: "user", content: "dummy follow-up" }
    ]

    for (const [name, prompt] of Object.entries(everyJudge)) {
      const conversation = (messages: number) =>
        slot(prompt({ ...turns, prompt: session }, { messages }), "conversation")

      expect(conversation(2), name).toBe(
        "user: Where's order 123?\n\n[… 1 earlier message omitted]\n\nsystem: dummy later notice\n\nuser: dummy follow-up"
      )
      expect(conversation(1), name).not.toContain("dummy later notice")
      expect(slot(prompt({ ...turns, prompt: session }, { messages: 2 }), "system"), name).toBe("dummy facts")
    }
  })

  it("show every judge the session's latest messages, after its opening request and the count of those left out, or all of them for null", () => {
    const history: ReadonlyArray<Message.Message> = [
      { role: "user", content: "dummy opening request" },
      ...Array.from({ length: 12 }, (_, i): ReadonlyArray<Message.Message> => [
        { role: "assistant", content: `dummy answer ${i}` },
        { role: "user", content: `dummy follow-up ${i}` }
      ]).flat()
    ]

    for (const [name, prompt] of Object.entries(everyJudge)) {
      const conversation = (context: Schema.Json) =>
        slot(prompt({ ...turns, prompt: history, system: "dummy system prompt" }, context), "conversation")

      expect(conversation({ messages: 3 }), name).toBe(
        `user: dummy opening request\n\n[… 21 earlier messages omitted]\n\n${renderedText(history.slice(-3))}`
      )
      expect(conversation({ messages: 23 }), name).toBe(
        `user: dummy opening request\n\n[… 1 earlier message omitted]\n\n${renderedText(history.slice(-23))}`
      )
      expect(conversation({ messages: 24 }), name).toBe(renderedText(history))
      expect(conversation({ messages: null }), name).toBe(renderedText(history))
      expect(conversation({}), name).toBe(
        `user: dummy opening request\n\n[… 4 earlier messages omitted]\n\n${renderedText(history.slice(-20))}`
      )
    }
  })

  it("show no judge the session or the system prompt when its context shows no message, only the replies it judges", () => {
    const shown = {
      ...turns,
      prompt: [request],
      system: "dummy system prompt",
      reply: { ...text, content: "dummy reply" }
    }

    for (const [name, prompt] of Object.entries(everyJudge)) {
      const alone = prompt(shown, { messages: 0 })

      expect(alone, name).not.toContain("<conversation>")
      expect(alone, name).not.toContain("dummy system prompt")
      expect(alone, name).not.toContain("Where's order 123?")
      expect(alone, name).toContain("dummy reply")
      expect(alone, name).not.toMatch(/\n\n\n/)
    }

    expect(slot(everyJudge.equivalence(shown, { messages: 0 }), "baseline")).toBe(
      slot(everyJudge.equivalence(shown), "baseline")
    )
  })

  const offered = Schema.decodeSync(Schema.Array(Tool.Tool))([
    {
      name: "get_order",
      description: "Dummy: looks up an order, its amounts in cents.",
      parameters: { type: "object", properties: { id: { type: "integer" } } }
    },
    { name: "refund_order", namespace: "billing", description: "Dummy: refunds an order." },
    { name: "cancel_order" }
  ])

  const toolSession = {
    prompt: [
      request,
      callTo("call_1", "get_order"),
      { role: "tool" as const, tool_call_id: "call_1", content: "{\"total\":1250}" }
    ],
    reference: callTo("call_2", "cancel_order"),
    reply: callTo("call_3", "refund_order", "billing"),
    tools: offered
  }

  const GET_ORDER = "- get_order: Dummy: looks up an order, its amounts in cents.\n" +
    "  Parameters (JSON Schema): {\"type\":\"object\",\"properties\":{\"id\":{\"type\":\"integer\"}}}"

  it("show every judge, by default, the definitions of only the tools called in what it's shown, saying it may have had others", () => {
    for (const [name, prompt] of Object.entries(everyJudge)) {
      const asked = prompt(toolSession)
      const baseline = name === "criteria" ? [] : ["- cancel_order: (no description)"]

      expect(slot(asked, "tools"), name).toBe(
        [GET_ORDER, "- billing.refund_order: Dummy: refunds an order.", ...baseline].join("\n")
      )
      expect(asked, name).toContain(
        "These are only the tools that were called: the assistant may have been offered others"
      )
      expect(asked.indexOf("<tools>"), name).toBeLessThan(asked.indexOf("<conversation>"))
    }
  })

  it("show every judge every tool offered under all, saying so, and none under none", () => {
    const session = { ...toolSession, reference: text, reply: text }

    for (const [name, prompt] of Object.entries(everyJudge)) {
      const all = prompt(session, { tools: "all" })

      expect(slot(all, "tools"), name).toBe(
        [GET_ORDER, "- billing.refund_order: Dummy: refunds an order.", "- cancel_order: (no description)"].join("\n")
      )
      expect(all, name).toContain("Every tool the assistant was offered")
      expect(all, name).not.toContain("only the tools that were called")

      const none = prompt(toolSession, { tools: "none" })

      expect(none, name).not.toContain("<tools>")
      expect(none, name).not.toMatch(/\n\n\n/)
      expect(none.replace(/\n\n<conversation>[^]*/, ""), name).toBe(
        prompt({ ...toolSession, tools: [] }).replace(/\n\n<conversation>[^]*/, "")
      )
    }
  })

  it("count as called only the tools whose calls or results a judge is shown, and show no block when none of them is offered", () => {
    for (const [name, prompt] of Object.entries(everyJudge)) {
      expect(slot(prompt({ ...toolSession, reply: text, reference: text }, { messages: 1 }), "tools"), name).toBe(
        GET_ORDER
      )
      expect(prompt({ ...toolSession, reply: text, reference: text }, { messages: 0 }), name).not.toContain("<tools>")
      expect(slot(prompt(toolSession, { messages: 0 }), "tools"), name).toBe(
        [
          "- billing.refund_order: Dummy: refunds an order.",
          ...(name === "criteria" ? [] : ["- cancel_order: (no description)"])
        ]
          .join("\n")
      )
    }
  })

  it("cap each tool's definition at maxChars, always keeping its name", () => {
    const described = { ...toolSession, tools: [{ ...offered[1]!, description: "dummy ".repeat(20) }] }

    for (const [name, prompt] of Object.entries(everyJudge)) {
      expect(slot(prompt(described, { maxChars: 30 }), "tools"), name).toBe(
        elided(`- billing.refund_order: ${"dummy ".repeat(20)}`, 30)
      )
    }
  })

  it("report every judge's view cut where a message or a tool's definition is elided, and not where it's shown whole or the window leaves messages out", () => {
    const long = "dummy ".repeat(20)
    const short: Message.Assistant = { role: "assistant", content: "dummy reply" }

    const session: ReadonlyArray<Message.Message> = [
      request,
      { role: "assistant", content: "dummy answer" },
      { role: "user", content: "dummy follow-up" }
    ]

    const shown = { prompt: session, reference: short, reply: short, tools: [] }
    const refunding = { ...shown, reply: callTo("call_1", "refund_order", "billing") }

    for (const [name, cut] of Object.entries(everyJudgeCut)) {
      expect(cut(shown, { maxChars: 60 }), name).toBe(false)
      expect(
        cut({ ...shown, prompt: [{ role: "system", content: long }, ...session], system: long }, { maxChars: 60 }),
        name
      )
        .toBe(false)
      expect(cut(shown, { messages: 1 }), name).toBe(false)
      expect(cut(shown, { messages: 0 }), name).toBe(false)
      expect(cut(refunding, { maxChars: 60 }), name).toBe(false)

      expect(cut({ ...shown, reply: { role: "assistant", content: long } }, { maxChars: 60 }), name).toBe(true)
      expect(cut({ ...shown, prompt: [...session, { role: "user", content: long }] }, { maxChars: 60 }), name).toBe(
        true
      )
      expect(cut({ ...refunding, tools: [{ ...offered[1]!, description: long }] }, { maxChars: 60 }), name).toBe(
        true
      )
    }
  })

  it("cap each message they render at maxChars, keeping its head and counting what's elided, and keep a cut call's name", () => {
    const long = "dummy ".repeat(20)
    const calling = { ...toolCall, content: "ab" }
    const conversation: ReadonlyArray<Message.Message> = [{ role: "user", content: long }]

    for (const judge of [Scorers.equivalence, Scorers.sensibleStep]) {
      const asked = (maxChars: number | null) =>
        contentOf(
          judge.prompt(
            { prompt: conversation, reference: calling, reply: { role: "assistant", content: long }, tools: [] },
            settingsOf({ maxChars })
          ).prompt
        )

      const whole = asked(null)
      const cut = asked(20)

      for (const tag of ["conversation", "candidate"]) expect(slot(cut, tag)).toBe(elided(slot(whole, tag) ?? "", 20))
      expect(slot(cut, "baseline")).toBe("ab\n→ get_order({\"fi[… 38 characters elided])")
      expect(whole).not.toContain("elided]")
    }

    const graded = (maxChars: number | null) =>
      everyJudge.criteria({
        prompt: conversation,
        reference: text,
        reply: { role: "assistant", content: long },
        tools: []
      }, {
        maxChars
      })

    for (const tag of ["conversation", "reply"]) {
      expect(slot(graded(20), tag)).toBe(elided(slot(graded(null), tag) ?? "", 20))
    }
  })

  it("show the criteria judge each criterion of its call, and never the baseline's reply", () => {
    const config = criteriaConfigOf({ perCall: 2 }, [
      { name: "a", text: "Dummy {reply} criterion a." },
      {
        name: "b",
        text: "Dummy criterion b.",
        choices: ["bad", "fair", "good"],
        notApplicable: "Dummy: b doesn't apply."
      },
      { name: "c", text: "Dummy criterion c." }
    ])

    const [first, second] = judgedBy(config, {
      prompt: [request],
      reference: { role: "assistant", content: "dummy baseline" },
      reply: text,
      tools: []
    }).calls.map(contentOf)

    expect(slot(first ?? "", "criteria")).toBe(
      [
        "- a: Dummy {reply} criterion a.\n  Answer one of, worst to best:\n  - \"no\"\n  - \"yes\"",
        "",
        "- b: Dummy criterion b.\n  Answer one of, worst to best:\n  - \"bad\"\n  - \"fair\"\n  - \"good\"",
        "  Or \"n/a\": Dummy: b doesn't apply."
      ].join("\n")
    )
    expect(slot(second ?? "", "criteria")).toContain("- c: Dummy criterion c.")
    expect(first).not.toContain("dummy baseline")
  })
})

describe("Scorers.ExplainedCriterion", () => {
  it("fills in a weight and choices left out as verifiers does", () => {
    const decodeOurs = Schema.decodeUnknownSync(Scorers.ExplainedCriterion)
    const decodeMirror = Schema.decodeUnknownSync(Criterion.Criterion)

    for (const { name, criterion, dumped } of verifiersCriteria.valid) {
      const ours = decodeOurs({ ...decodeMirror(criterion), name: "dummy", text: "Dummy criterion." })
      const filled = decodeMirror(dumped)

      expect({ name, weight: ours.weight, choices: ours.choices }).toEqual({
        name,
        weight: filled.weight,
        choices: filled.choices
      })
    }
  })
})

describe("the criteria judge", () => {
  const turns = { prompt: [request], reference: text, reply: text, tools: [] }

  it("reads only a criterion's own meanings and answers, so choices and names like an object's members are plain", () => {
    const { calls, judged } = judgedBy(
      criteriaConfigOf({ perCall: null }, [
        { name: "__proto__", text: "Dummy criterion.", choices: ["no", "constructor"] },
        { name: "toString", text: "Dummy other criterion.", choices: ["no", "constructor"] }
      ]),
      turns,
      "constructor"
    )

    expect(judged.reward).toBe(1)
    expect(judged.metrics).toEqual({ "manners/__proto__": 1, "manners/toString": 1 })
    expect(Object.keys(judged.metrics)).toEqual(["manners/__proto__", "manners/toString"])
    expect(slot(contentOf(calls[0]!), "criteria")).toContain("  - \"no\"\n  - \"constructor\"\n")
    expect(JSON.stringify(calls[0]!.settings)).not.toContain("function")
  })

  it("is cut when the view its calls share is, never by its criteria, which every call shows whole", () => {
    const long = "dummy ".repeat(20)

    const config = criteriaConfigOf({ perCall: 1, context: { maxChars: 60 } }, [
      { name: "a", text: long },
      { name: "b", text: "Dummy criterion b." }
    ])

    const whole = judgedBy(config, turns)
    const cut = judgedBy(config, { ...turns, reply: { role: "assistant", content: long } })

    expect(whole.judged.cut).toBe(false)
    expect(whole.calls.map(contentOf).filter((asked) => asked.includes("elided]"))).toEqual([])
    expect(cut.judged.cut).toBe(true)
    expect(cut.calls.map(contentOf).filter((asked) => asked.includes("elided]"))).toHaveLength(2)
  })

  it.effect("grades its calls at once, and when one fails interrupts the rest", () =>
    Effect.gen(function*() {
      const started = yield* Latch.make()

      const interrupted = yield* Latch.make()

      const criteria = [{ name: "a", text: "Dummy a." }, { name: "b", text: "Dummy b." }]

      const { judge } = yield* Scorers.criteria.configured(
        criteriaConfigOf({ perCall: 1 }, criteria),
        Ids.ScorerName.make("manners")
      )

      const failure = new Verifiers.VerifierError({
        reason: "Failed",
        scorer: Ids.ScorerName.make("manners"),
        cause: "dummy"
      })

      const exit = yield* Effect.exit(
        judge(
          turns,
          (_verdicts, prompt) =>
            contentOf(prompt).includes("- a:")
              ? Effect.andThen(started.open, Effect.never).pipe(Effect.onInterrupt(() => interrupted.open))
              : Effect.andThen(started.await, Effect.fail(failure)),
          2,
          blind
        )
      )

      expect(exit).toStrictEqual(Exit.fail(failure))
      yield* interrupted.await
    }))

  it.effect("makes at most as many calls at once as it is asked to", () =>
    Effect.gen(function*() {
      const criteria = ["a", "b", "c", "d"].map((name) => ({ name, text: `Dummy ${name}.` }))

      const answer = JSON.stringify(
        Object.fromEntries(criteria.map(({ name }) => [name, { reason: "dummy", verdict: "no" }]))
      )

      const { judge } = yield* Scorers.criteria.configured(
        criteriaConfigOf({ perCall: 1 }, criteria),
        Ids.ScorerName.make("manners")
      )

      const most = Effect.fnUntraced(function*(concurrency: number) {
        let inFlight = 0
        let peak = 0

        yield* judge(
          turns,
          (verdicts) =>
            Effect.gen(function*() {
              inFlight++
              peak = Math.max(peak, inFlight)
              yield* Effect.yieldNow
              inFlight--

              return {
                recorded: Result.getOrThrow(verdicts.read(answer)).recorded,
                calls: [Ids.JudgeCallId.make("00000000-0000-4000-8000-000000000000")],
                disagreed: false
              }
            }),
          concurrency,
          blind
        )

        return peak
      })

      expect([yield* most(1), yield* most(2)]).toEqual([1, 2])
    }))
})

const voted = (scores: Arr.NonEmptyReadonlyArray<number | null>) =>
  Scorers.voted(Arr.map(scores, (score) => score === null ? null : Score.Score.make(score)))

const callIds = (count: number) =>
  Array.from({ length: count }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`)

describe("Scorers.voted", () => {
  it("records what most answers gave, and says whether they disagreed", () => {
    expect(voted([1, 1])).toEqual({ recorded: 1, disagreed: false })
    expect(voted([null, null])).toEqual({ recorded: null, disagreed: false })
    expect(voted([1, 0, 0])).toEqual({ recorded: 0, disagreed: true })
    expect(voted([0.5, 1, 0.5])).toEqual({ recorded: 0.5, disagreed: true })
    expect(voted([null, 1, null])).toEqual({ recorded: null, disagreed: true })
  })

  it("records the middle of three that all differ, and the lower of the other two where one is n/a", () => {
    expect(voted([1, 0, 0.5])).toEqual({ recorded: 0.5, disagreed: true })
    expect(voted([0.5, 1, 0])).toEqual({ recorded: 0.5, disagreed: true })
    expect(voted([1, null, 0.5])).toEqual({ recorded: 0.5, disagreed: true })
    expect(voted([null, 0, 1])).toEqual({ recorded: 0, disagreed: true })
  })
})

describe("Scorers.askedTwice", () => {
  const turns = { prompt: [request], reference: text, reply: text, tools: [] }

  const askedTwiceBy = (config: JudgeConfig.JudgeConfig, answers: ReadonlyArray<Readonly<Record<string, string>>>) => {
    let made = 0

    const judged = Effect.runSync(
      Effect.flatMap(
        Scorers.criteria.configured(config, Ids.ScorerName.make("manners")),
        ({ judge }) =>
          judge(
            turns,
            Scorers.askedTwice((verdicts) =>
              Effect.sync(() => {
                const answer = answers[made] ?? {}
                made++

                return {
                  recorded: Result.getOrThrow(verdicts.read(JSON.stringify(
                    Object.fromEntries(
                      Object.entries(answer).map(([name, verdict]) => [name, { reason: "dummy", verdict }])
                    )
                  ))).recorded,
                  calls: [Ids.JudgeCallId.make(`00000000-0000-4000-8000-${String(made).padStart(12, "0")}`)],
                  disagreed: false
                }
              })
            ),
            1,
            blind
          )
      )
    )

    return { judged, made }
  }

  const one = criteriaConfigOf({}, [{ name: "a", text: "Dummy a." }])

  it("asks each question twice, and records the answer they agree on with both calls", () => {
    const { judged, made } = askedTwiceBy(one, [{ a: "yes" }, { a: "yes" }, { a: "no" }])

    expect(made).toBe(2)
    expect(judged.metrics).toEqual({ "manners/a": 1 })
    expect(judged.calls).toEqual(callIds(2))
    expect(judged.disagreed).toBe(false)
  })

  it("asks a third time where the two differ, and records the vote with every call", () => {
    const { judged, made } = askedTwiceBy(one, [{ a: "yes" }, { a: "no" }, { a: "no" }])

    expect(made).toBe(3)
    expect(judged.metrics).toEqual({ "manners/a": 0 })
    expect(judged.calls).toEqual(callIds(3))
    expect(judged.disagreed).toBe(true)
  })

  it("votes on each criterion a call grades on its own, asking again where any of them disagreed", () => {
    const both = criteriaConfigOf({ perCall: null }, [
      { name: "a", text: "Dummy a." },
      { name: "b", text: "Dummy b.", choices: ["no", "partly", "yes"], notApplicable: "Dummy." }
    ])

    const { judged, made } = askedTwiceBy(both, [
      { a: "yes", b: "partly" },
      { a: "yes", b: Scorers.NOT_APPLICABLE },
      { a: "no", b: "yes" }
    ])

    expect(made).toBe(3)
    expect(judged.metrics).toEqual({ "manners/a": 1, "manners/b": 0.5 })
    expect(judged.calls).toEqual(callIds(3))
    expect(judged.disagreed).toBe(true)
  })
})

describe("every judge's prompt", () => {
  const huge = "dummy ".repeat(2000)

  const turns = {
    prompt: [{ role: "user" as const, content: huge }],
    reference: text,
    reply: { role: "assistant" as const, content: huge },
    tools: []
  }

  it("cuts a message at 8000 characters by default, and shows it whole when maxChars is null", () => {
    for (const [name, prompt] of Object.entries(everyJudge)) {
      const capped = prompt(turns)
      const whole = prompt(turns, { maxChars: null })
      const tag = capped.includes("<candidate>") ? "candidate" : "reply"

      expect(slot(capped, tag), name).toBe(elided(huge, 8000))
      expect(slot(whole, tag), name).toBe(huge)
      expect(slot(capped, "conversation"), name).toBe(`user: ${elided(huge, 8000 - "user: ".length)}`)
    }

    const data = dataOf([request, { role: "assistant", content: "dummy answer" }])
    const steps = [stepAt(data, 1, turns.reply)]

    expect(contentOf(Scorers.trajectory(data, steps, judgeOf()))).toContain(`candidate: ${elided(huge, 8000)}`)
  })
})

const stepAt = (data: ReplayTask.Data, index: number, reply: Message.Assistant): Trajectory.Step => {
  const at = ReplayTask.MessageIndex.make(index)

  return { point: ReplayTask.pointAt(data, at), baseline: ReplayTask.referenceAt(data, at), reply }
}

const judgeOf = (fields: Schema.JsonObject = {}) =>
  Schema.decodeSync(ReplayEnv.TrajectoryJudge)({ model: judge, ...fields })

describe("the trajectory judge's prompt", () => {
  const conversation = [
    request,
    { role: "assistant", tool_calls: [{ id: "call_1", name: "get_order", arguments: "{ \"id\": 123 }" }] },
    { role: "tool", tool_call_id: "call_1", content: "{\"status\":\"shipped\"}" },
    { role: "assistant", content: "It shipped." },
    { role: "user", content: "dummy follow-up" }
  ]

  const data = dataOf(conversation, "dummy system prompt")

  const stepsAt = (indices: ReadonlyArray<number>) =>
    indices.map((index) => stepAt(data, index, { role: "assistant", content: `dummy reply ${index}` }))

  it("shows the whole conversation, the baseline's and candidate's turns side by side at each step, numbered in order", () => {
    const asked = contentOf(Scorers.trajectory(data, stepsAt([3, 1]), judgeOf()))

    expect(slot(asked, "steps")).toBe(
      [
        "user: Where's order 123?",
        "[step 1]\nbaseline: → get_order({\"id\":123})\ncandidate: dummy reply 1",
        "tool result (get_order): {\"status\":\"shipped\"}",
        "[step 2]\nbaseline: It shipped.\ncandidate: dummy reply 3",
        "user: dummy follow-up"
      ].join("\n\n")
    )
    expect(slot(asked, "system")).toBe("dummy system prompt")
  })

  it("shows the definitions of the tools called across the conversation and the candidate's steps, or none", () => {
    const answered = dataOf([request, { role: "assistant", content: "It shipped." }])

    const asked = (reply: Message.Assistant, context: Schema.JsonObject = {}) =>
      contentOf(
        Scorers.trajectory(
          answered,
          [stepAt(answered, 1, reply)],
          judgeOf({ context })
        )
      )

    const lookup: Message.Assistant = {
      role: "assistant",
      tool_calls: [{ id: "call_a", name: Tool.Name.make("get_order"), arguments: "{}" }]
    }

    expect(slot(asked(lookup), "tools")).toBe("- get_order: Looks up an order.")
    expect(asked(text)).not.toContain("<tools>")
    expect(slot(asked(text, { tools: "all" }), "tools")).toBe("- get_order: Looks up an order.")
    expect(asked(lookup, { tools: "none" })).not.toContain("<tools>")
    expect(slot(contentOf(Scorers.trajectory(data, stepsAt([3]), judgeOf())), "tools")).toBe(
      "- get_order: Looks up an order."
    )
  })

  it("shows the system messages the conversation opens with after the system prompt, whole, and later ones in place", () => {
    const facts = `dummy facts ${"x".repeat(40)}`

    const told = dataOf([
      { role: "system", content: facts },
      ...conversation.slice(0, 4),
      { role: "system", content: "dummy later notice" },
      ...conversation.slice(4)
    ])

    const asked = contentOf(
      Scorers.trajectory(
        told,
        [stepAt(told, 2, text)],
        judgeOf({ context: { maxChars: 30 } })
      )
    )

    expect(slot(asked, "system")).toBe(`You are a support agent.\n\n${facts}`)
    expect(slot(asked, "steps")).not.toContain("facts")
    expect(slot(asked, "steps")).toContain(
      "assistant: It shipped.\n\nsystem: dummy later notice\n\nuser: dummy follow-up"
    )
  })

  it("shows a step's baseline in place of the message there, which the conversation after it goes on from", () => {
    const whole: Message.Assistant = { role: "assistant", content: "It shipped Monday.\n\nIt arrives Friday." }
    const heard = dataOf([...conversation.slice(0, 3), { role: "assistant", content: "It shipped Monday. It..." }])

    const asked = slot(
      contentOf(Scorers.trajectory(heard, [{ ...stepAt(heard, 3, text), baseline: whole }], judgeOf())),
      "steps"
    )

    expect(asked).toContain(`[step 1]\nbaseline: ${whole.content}\ncandidate: ${text.content}`)
    expect(asked).not.toContain("It...")
  })

  it("leaves a turn that isn't a step as recorded", () => {
    const asked = contentOf(Scorers.trajectory(data, stepsAt([3]), judgeOf()))

    expect(slot(asked, "steps")).toContain("user: Where's order 123?\n\nassistant: → get_order({\"id\":123})\n\n")
    expect(slot(asked, "steps")).not.toContain("[step 2]")
  })

  it("carries the judge's guidance just before its closing question, which names it, and nothing for it without guidance", () => {
    const guided = contentOf(
      Scorers.trajectory(data, stepsAt([1]), judgeOf({ guidance: "Dummy {steps} guidance {accepted}." }))
    )

    const unguided = contentOf(Scorers.trajectory(data, stepsAt([1]), judgeOf()))

    expect(guided).toContain("<guidance>\nDummy {steps} guidance {accepted}.\n</guidance>\n\n")
    expect(guided.indexOf("<guidance>")).toBeGreaterThan(guided.indexOf("</steps>"))
    expect(guided.split("\n\n").at(-2)).toMatch(/<\/guidance>$/)

    const { after, before, inserted } = insertion(closingOf(guided), closingOf(unguided))

    expect(closingOf(guided).startsWith(before)).toBe(true)
    expect(inserted).toContain("instructions")
    expect(after).toMatch(/^, or "no"/)
    expect(unguided).not.toContain("guidance>")
    expect(unguided).not.toMatch(/\{(guidance|accepted)\}/)
    expect(unguided).not.toMatch(/\n\n\n/)
    expect(guided.replace(/Instructions for this workload[^]*?<\/guidance>\n\n/, "").replace(inserted, "")).toBe(
      unguided
    )
  })

  it("caps each message it renders at maxChars, both turns of a step included", () => {
    const long = "dummy ".repeat(20)

    const steps = [stepAt(data, 3, { role: "assistant", content: long })]

    const asked = (maxChars: number | null) =>
      slot(contentOf(Scorers.trajectory(data, steps, judgeOf({ context: { maxChars } }))), "steps") ?? ""

    expect(asked(null)).toContain(`candidate: ${long}\n`)
    expect(asked(null)).not.toContain("elided]")
    expect(asked(11)).toContain(`baseline: It shipped.\ncandidate: ${elided(long, 11)}`)
    expect(asked(11)).toContain(`${elided("user: Where's order 123?", 11)}\n\n`)
  })

  it("shows every call of a turn past maxChars by name, cutting only their arguments", () => {
    const steps = [stepAt(data, 1, {
      role: "assistant",
      tool_calls: [
        { id: "call_a", name: Tool.Name.make("save"), arguments: JSON.stringify({ note: "dummy ".repeat(20) }) },
        { id: "call_b", name: Tool.Name.make("notify"), arguments: "{}" }
      ]
    })]

    const asked = slot(contentOf(Scorers.trajectory(data, steps, judgeOf({ context: { maxChars: 20 } }))), "steps")

    expect(asked).toContain(
      "candidate: → save({\"note\":\"dum[… 119 characters elided])\n→ notify([… 2 characters elided])"
    )
  })
})

const verdictReply = (verdict: string) => JSON.stringify({ reason: "dummy", verdict })

describe("the fromBaseline judges' verdicts", () => {
  it("read a reply that holds yes or no as 1 or 0, and fail any other, n/a included", () => {
    for (const judge of [Scorers.equivalence, Scorers.sensibleStep]) {
      expect(Result.getOrThrow(judge.verdicts.read(verdictReply("no")))).toEqual({
        answer: { reason: "dummy", verdict: "no" },
        recorded: 0
      })
      expect(Result.getOrThrow(judge.verdicts.read(verdictReply("yes"))).recorded).toBe(1)

      const replies = ["", "yes", "{\"verdict\":\"yes\"}", verdictReply("maybe"), verdictReply(Scorers.NOT_APPLICABLE)]

      for (const reply of replies) {
        expect(Result.isFailure(judge.verdicts.read(reply)), reply).toBe(true)
      }
    }

    expect(JSON.stringify(Scorers.equivalence.verdicts.settings.output)).toContain("\"enum\":[\"yes\",\"no\"]")
  })
})

describe("Scorers.fill", () => {
  it("fills a template as verifiers' Judge.build_messages does", () => {
    for (const { name, template, fields, messages } of buildMessages.cases) {
      expect(Scorers.fill(template, fields), name).toBe(messages)
    }
  })
})

describe("Scorers.render", () => {
  it("writes each message as judge text, a blank line apart, with its role", () => {
    expect(
      Scorers.render([
        { role: "system", content: "dummy notice" },
        { role: "user", content: [{ type: "text", text: "look" }, { type: "text", text: "closer" }] },
        { role: "user", content: [{ type: "text", text: "see" }, { type: "image_url", image_url: { url: "dummy" } }] },
        {
          role: "assistant",
          content: "Looking it up.",
          tool_calls: [
            { id: "call_1", name: Tool.Name.make("get_order"), arguments: "{ \"b\": 1, \"a\": [2] }" },
            { id: "call_2", type: "custom", name: Tool.Name.make("apply_patch"), arguments: "{ raw input }" }
          ]
        },
        { role: "tool", tool_call_id: "call_1", content: "dummy result" },
        { role: "assistant", content: "" }
      ])
    ).toEqual({
      parts: [
        { type: "text", text: "system: dummy notice\n\nuser: look\ncloser\n\nuser: see\n" },
        { type: "image_url", image_url: { url: "dummy" } },
        {
          type: "text",
          text: [
            "",
            "assistant: Looking it up.\n→ get_order({\"a\":[2],\"b\":1})\n→ apply_patch({ raw input })",
            "tool result (get_order): dummy result",
            "assistant: (empty reply)"
          ].join("\n\n")
        }
      ],
      cut: false
    })
  })

  it("names a tool result by the call it answers in the conversation, when the call isn't rendered", () => {
    const conversation: ReadonlyArray<Message.Message> = [
      request,
      { role: "assistant", tool_calls: [{ id: "call_1", name: Tool.Name.make("get_order"), arguments: "{}" }] },
      { role: "tool", tool_call_id: "call_1", content: "dummy result" }
    ]

    expect(renderedText(conversation.slice(2), conversation)).toBe("tool result (get_order): dummy result")
    expect(renderedText(conversation.slice(2))).toBe("tool result (unknown tool): dummy result")
  })

  it("counts an image nothing against maxChars", () => {
    const image: Message.ContentPart = { type: "image_url", image_url: { url: "dummy" } }

    const seen: Message.Message = {
      role: "user",
      content: [{ type: "text", text: "see" }, image, { type: "text", text: "it" }]
    }

    expect(Scorers.render([seen], [seen], "user: see\n\nit".length)).toEqual({
      parts: [{ type: "text", text: "user: see\n" }, image, { type: "text", text: "\nit" }],
      cut: false
    })
  })
})

describe("the judges' view of an image", () => {
  const scan = "data:image/png;base64,ZHVtbXkgc2Nhbg=="

  const scanned: Message.Message = {
    role: "user",
    content: [{ type: "text", text: "Read this scan." }, { type: "image_url", image_url: { url: scan } }]
  }

  const reply: Message.Assistant = { role: "assistant", content: "It is a packing list." }
  const turns: Turns = { prompt: [scanned], reference: text, reply, tools: [] }

  const seeing: Scorers.Sight = { takes: () => true, perCall: 3 }

  const criteriaOf = (sight: Scorers.Sight, of: Turns = turns, context: Schema.Json = {}) => {
    const { calls, judged } = judgedBy(criteriaConfigOf({ context }), of, undefined, sight)
    const [only] = calls[0]!.messages

    return { content: only?.content, judged }
  }

  const everyJudgeOf = (sight: Scorers.Sight, of: Turns = turns, context: Schema.Json = {}) => ({
    equivalence: Scorers.equivalence.prompt(of, settingsOf(context), sight),
    sensible_step: Scorers.sensibleStep.prompt(of, settingsOf(context), sight),
    criteria: (() => {
      const { content, judged } = criteriaOf(sight, of, context)

      return { prompt: { messages: [{ role: "user" as const, content: content! }] }, unseen: judged.unseen }
    })()
  })

  const imagesIn = (content: Message.Content | null | undefined) =>
    Predicate.isString(content) || content == null
      ? []
      : content.flatMap((part) => part.type === "image_url" ? [part.image_url.url] : [])

  const unseenIn = (content: Message.Content | null | undefined) =>
    (Predicate.isString(content) || content == null
      ? [content ?? ""]
      : content.flatMap((part) => part.type === "text" ? [part.text] : []))
      .join("").split("[An image was here").length - 1

  it("sends every judge whose model takes images each image of what it is shown, in place, between its text", () => {
    for (const [name, asked] of Object.entries(everyJudgeOf(seeing))) {
      const [only] = asked.prompt.messages
      const content = only?.content

      expect(imagesIn(content), name).toEqual([scan])
      expect(asked.unseen, name).toBe(false)

      if (Predicate.isString(content) || content == null) throw new Error(`${name}: no parts`)
      const at = content.findIndex((part) => part.type === "image_url")
      const before = content[at - 1]
      const after = content[at + 1]

      expect(before?.type === "text" && before.text.endsWith("user: Read this scan.\n"), name).toBe(true)
      expect(after?.type === "text" && after.text.startsWith("\n</conversation>"), name).toBe(true)
    }
  })

  it("tells every judge whose model doesn't take images, where each was, that it can't see it, and records it unseen", () => {
    for (const [name, asked] of Object.entries(everyJudgeOf(blind))) {
      const content = contentOf(asked.prompt)

      expect(content, name).toContain("user: Read this scan.\n[An image was here")
      expect(content, name).toContain("don't assess anything that depends on what it shows")
      expect(content, name).not.toContain(scan)
      expect(asked.unseen, name).toBe(true)
    }
  })

  it("sends a judge with no image in what it's shown exactly what it sends without images, as plain text", () => {
    const plain: Turns = { prompt: [request], reference: text, reply, tools: [] }
    const outside: Turns = { prompt: [scanned, reply, request], reference: text, reply, tools: [] }

    const judges = Arr.zip(Object.entries(everyJudgeOf(seeing, plain)), Object.values(everyJudgeOf(blind, plain)))

    for (const [[name, seen], unseen] of judges) {
      expect(seen.prompt.messages, name).toEqual(unseen.prompt.messages)
      expect(contentOf(seen.prompt), name).not.toContain("image")
      expect(unseen.unseen, name).toBe(false)
    }

    for (const asked of Object.values(everyJudgeOf(blind, outside, { messages: 0 }))) {
      expect(asked.unseen).toBe(false)
    }
  })

  it("keeps an image a cap would reach whole, cutting only the text around it", () => {
    const long: Turns = {
      prompt: [{
        role: "user",
        content: [{ type: "text", text: "x".repeat(50) }, { type: "image_url", image_url: { url: scan } }, {
          type: "text",
          text: "y".repeat(50)
        }]
      }],
      reference: text,
      reply,
      tools: []
    }

    const asked = Scorers.equivalence.prompt(long, settingsOf({ maxChars: 20 }), seeing)
    const [only] = asked.prompt.messages

    expect(imagesIn(only?.content)).toEqual([scan])
    expect(asked.cut).toBe(true)
  })

  it("sends at most as many images as its model takes in a call, the latest, and tells the judge where each earlier one was", () => {
    const urls = Arr.makeBy(seeing.perCall + 2, (i) => `data:image/png;base64,ZHVtbXk${i}`)

    const many: Turns = {
      prompt: urls.map((url) => ({ role: "user", content: [{ type: "image_url", image_url: { url } }] })),
      reference: text,
      reply,
      tools: []
    }

    for (const [name, asked] of Object.entries(everyJudgeOf(seeing, many, { messages: null }))) {
      const [only] = asked.prompt.messages

      expect(imagesIn(only?.content), name).toEqual(urls.slice(2))
      expect(unseenIn(only?.content), name).toBe(2)
      expect(asked.unseen, name).toBe(true)
    }
  })

  it("tells a judge where each image was that its model doesn't take, sending those it does", () => {
    const linked = "https://example.com/dummy-scan.png"

    const both: Turns = {
      prompt: [{
        role: "user",
        content: [{ type: "image_url", image_url: { url: linked } }, { type: "image_url", image_url: { url: scan } }]
      }],
      reference: text,
      reply,
      tools: []
    }

    for (
      const [name, asked] of Object.entries(everyJudgeOf({ ...seeing, takes: (url) => url.startsWith("data:") }, both))
    ) {
      const [only] = asked.prompt.messages

      expect(imagesIn(only?.content), name).toEqual([scan])
      expect(unseenIn(only?.content), name).toBe(1)
      expect(JSON.stringify(only?.content), name).not.toContain(linked)
      expect(asked.unseen, name).toBe(true)
    }
  })

  it("sends the trajectory judge each image of the conversation in place, or tells it where one was", () => {
    const data = dataOf([scanned, { role: "assistant", content: "It shipped." }])
    const steps = [stepAt(data, 1, reply)]

    const [seen] = Scorers.trajectory(data, steps, judgeOf(), seeing).messages
    expect(imagesIn(seen?.content)).toEqual([scan])

    const unseen = contentOf(Scorers.trajectory(data, steps, judgeOf(), blind))
    expect(unseen).toContain("user: Read this scan.\n[An image was here")
    expect(unseen).not.toContain(scan)
  })
})

describe("the judges' prompts about a session holding no image", () => {
  const conversation: ReadonlyArray<Message.Message> = [
    { role: "system", content: "Answer in English." },
    {
      role: "user",
      content: [
        { type: "text", text: "Where's order 123? I placed it two weeks ago." },
        { type: "text", text: "It was due Monday." }
      ]
    },
    {
      role: "assistant",
      content: "Looking it up.",
      tool_calls: [{ id: "call_1", name: Tool.Name.make("get_order"), arguments: "{ \"id\": 123 }" }]
    },
    {
      role: "tool",
      tool_call_id: "call_1",
      content: "{\"status\":\"shipped\",\"carrier\":\"dummy carrier\",\"eta\":\"Friday\"}"
    },
    { role: "assistant", content: "It shipped on Tuesday, two days late, and should arrive by Friday." },
    { role: "user", content: "And order 456?" }
  ]

  const turns: Turns = {
    prompt: conversation,
    reference: {
      role: "assistant",
      tool_calls: [{ id: "call_2", name: Tool.Name.make("get_order"), arguments: "{\"id\":456}" }]
    },
    reply: { role: "assistant", content: "Let me look up order 456 for you right away." },
    tools: Schema.decodeSync(Schema.Array(Tool.Tool))([
      { type: "function", name: "get_order", description: "Looks up an order.", parameters: {} }
    ]),
    system: "You are a support agent."
  }

  const criteria = [{ name: "polite", text: "Is polite." }, { name: "accurate", text: "States the order's status." }]
  const data = dataOf(conversation, "You are a support agent.")

  const steps = [
    stepAt(data, 2, { role: "assistant", content: "Checking order 123." }),
    stepAt(data, 4, { role: "assistant", content: "It shipped Tuesday." })
  ]

  const promptsAt = (name: string, maxChars: number | null) => {
    const context = maxChars === null ? {} : { maxChars }

    return {
      [`equivalence.${name}`]: contentOf(Scorers.equivalence.prompt(turns, settingsOf(context)).prompt),
      [`sensible_step.${name}`]: contentOf(Scorers.sensibleStep.prompt(turns, settingsOf(context)).prompt),
      [`criteria.${name}`]: judgedBy(criteriaConfigOf({ perCall: 1, askTwice: true, context }, criteria), turns)
        .calls.map(contentOf),
      [`trajectory.${name}`]: contentOf(Scorers.trajectory(data, steps, judgeOf({ context: { maxChars } })))
    }
  }

  it("are each judge's prompt from before judges could be sent images, byte for byte, whole and capped", () => {
    expect({ ...promptsAt("whole", null), ...promptsAt("capped", 30) }).toEqual(judgePrompts)
  })
})

describe("Scorers.judgeCall", () => {
  it("records each exchange as verifiers' Judge.complete has Trace.record_judge_call record it", () => {
    const encode = Schema.encodeSync(JudgeCall.JudgeCall)

    for (const { name, judge, model, messages, content, parsed, usage, judge_calls } of recordedCalls.cases) {
      const completion = { reply: { role: "assistant" as const, content }, call: usage === null ? {} : { usage } }
      const call = Scorers.judgeCall(judge, model, messages, completion, parsed)

      expect({ name, calls: [encode(call)] }).toStrictEqual({ name, calls: judge_calls })
    }
  })
})

describe("Scorers.layer without availability", () => {
  it.effect("defaults to permissive defaultSight (data: and https:// allowed, http:// unseen) over pure ports", () =>
    Effect.gen(function*() {
      const dataUrl = "data:image/png;base64,AA=="
      const httpsUrl = "https://example.com/scan.png"
      const httpUrl = "http://example.com/scan.png"
      const modelCall = { model: "dummy/judge", finish_reason: "stop" as const }

      const scripted = TestModelClient.layerScripted([
        Effect.succeed({
          reply: { role: "assistant", content: JSON.stringify({ reason: "dummy", verdict: "yes" }) },
          call: modelCall
        })
      ])

      const pure = Scorers.layer().pipe(
        Layer.provideMerge(
          Layer.merge(scripted, TrialSink.layerMemory.pipe(Layer.provide(SecureRandom.layerWebCrypto)))
        )
      )

      const config = built({ judges: { right_answer: { scorer: "equivalence", model: judge } } })

      const prompt: ReadonlyArray<Message.Message> = [{
        role: "user",
        content: [
          { type: "text", text: "Check these images." },
          { type: "image_url", image_url: { url: dataUrl } },
          { type: "image_url", image_url: { url: httpsUrl } },
          { type: "image_url", image_url: { url: httpUrl } }
        ]
      }]

      const { memory, requests, scores } = yield* Effect.gen(function*() {
        const verifiers = yield* Verifiers.Verifiers
        const recorded = yield* TestModelClient.Recorded
        const sinkMemory = yield* TrialSink.Memory

        const scores = yield* verifiers.score({
          config,
          attempt: attemptOf(text, text, prompt),
          concurrency: 1
        })

        return { scores, requests: yield* recorded.requests, memory: yield* sinkMemory.judgeCalls }
      }).pipe(Effect.provide(pure))

      expect(scores.rewards[Ids.ScorerName.make("right_answer")]?.score).toBe(1)
      expect(scores.unseen).toEqual([Ids.ScorerName.make("right_answer")])
      expect(requests).toHaveLength(1)

      const sent = requests[0]?.prompt.messages[0]?.content
      expect(Array.isArray(sent)).toBe(true)

      const urls = (Array.isArray(sent) ? sent : []).flatMap((part) =>
        part.type === "image_url" ? [part.image_url.url] : []
      )

      expect(urls).toEqual([dataUrl, httpsUrl])
      expect(memory).toHaveLength(1)
      expect(memory[0]?.modelCall).toBe(modelCall)
    }))
})
