import { describe, expect, it } from "@effect/vitest"
import {
  Anthropic,
  Chat,
  ChatCompletions,
  ClientRequest,
  Ids,
  Messages,
  Settings,
  Tokens,
  Tool,
  Wire
} from "@measuredintelligence/evals-core"
import { Option, Record, Schema, Struct } from "effect"

const { Output, Reasoning, ToolMode } = Settings

const schema = Settings.JsonSchema.make({ type: "object", properties: { verdict: { type: "string" } } })

const json = (name: string | undefined, strict: boolean) =>
  Output.cases.Json.make({ name: name === undefined ? undefined : Settings.OutputName.make(name), schema, strict })

const effort = (level: Settings.Effort) => Reasoning.cases.Effort.make({ level })

const getOrder = ToolMode.cases.Tool.make({ name: Tool.Name.make("get_order") })

describe("Settings.readChat", () => {
  it("reads each of OpenAI's spellings, and top_k", () => {
    const cases = [
      [{ reasoning_effort: "high" }, { reasoning: effort("high") }],
      [{ response_format: { type: "json_schema", json_schema: { name: "verdict", schema, strict: true } } }, {
        output: json("verdict", true)
      }],
      [{ response_format: { type: "json_schema", json_schema: { name: "verdict", schema } } }, {
        output: json("verdict", false)
      }],
      [{ response_format: { type: "json_schema", json_schema: { schema, strict: true } } }, {
        output: json(undefined, true)
      }],
      [{ response_format: { type: "json_object" } }, { output: Output.cases.JsonObject.make({}) }],
      [{ response_format: { type: "text" } }, {}],
      [{ tool_choice: "auto" }, { toolChoice: { mode: ToolMode.cases.Auto.make({}) } }],
      [{ tool_choice: "none" }, { toolChoice: { mode: ToolMode.cases.None.make({}) } }],
      [{ tool_choice: "required", parallel_tool_calls: false }, {
        toolChoice: { mode: ToolMode.cases.Required.make({}), parallel: false }
      }],
      [{ tool_choice: { type: "function", function: { name: "get_order" } } }, { toolChoice: { mode: getOrder } }],
      [{ parallel_tool_calls: true }, { toolChoice: { parallel: true } }],
      [{ max_tokens: 256 }, { maxTokens: 256 }],
      [{ max_completion_tokens: 128 }, { maxTokens: 128 }],
      [{ max_tokens: 256, max_completion_tokens: 256 }, { maxTokens: 256 }],
      [{ temperature: 0.2, top_p: 0.9, top_k: 40 }, { temperature: 0.2, topP: 0.9, topK: 40 }],
      [{ stop: "END" }, { stop: ["END"] }],
      [{ stop: ["END", "STOP"] }, { stop: ["END", "STOP"] }]
    ] as const

    for (const [keys, settings] of cases) {
      expect(Settings.readChat(keys), JSON.stringify(keys)).toEqual({ settings, unread: [] })
    }
  })

  it("reads what OpenAI's keys can't say from OpenRouter's reasoning object, under extra_body or not", () => {
    const cases = [
      [{ extra_body: { reasoning: { max_tokens: 2048 } } }, {
        reasoning: Reasoning.cases.Budget.make({ tokens: Tokens.TokenCount.make(2048) })
      }],
      [{ extra_body: { reasoning: { enabled: true } } }, { reasoning: Reasoning.cases.Auto.make({}) }],
      [{ extra_body: { reasoning: { enabled: false } } }, { reasoning: Reasoning.cases.Off.make({}) }],
      [{ extra_body: { reasoning: { effort: "high" } } }, { reasoning: effort("high") }],
      [{ reasoning: { effort: "none" } }, { reasoning: effort("none") }],
      [{ reasoning_effort: "none" }, { reasoning: effort("none") }]
    ] as const

    for (const [keys, settings] of cases) {
      expect(Settings.readChat(keys), JSON.stringify(keys)).toEqual({ settings, unread: [] })
    }

    expect(Settings.readChat({ reasoning_effort: "low", extra_body: { reasoning: { max_tokens: 64 } } })).toEqual({
      settings: { reasoning: effort("low") },
      unread: ["extra_body.reasoning"]
    })
    expect(Settings.readChat({ extra_body: { reasoning: { exclude: true } } })).toEqual({
      settings: {},
      unread: ["extra_body.reasoning"]
    })
  })

  it("reads extra_body's keys as the request sends them, on the top level, where the top-level key wins", () => {
    expect(Settings.readChat({ top_p: 0.5, extra_body: { top_k: 40, top_p: 0.9, dummy_option: true } })).toEqual({
      settings: { topK: 40, topP: 0.5 },
      unread: ["extra_body.dummy_option"]
    })
    expect(Settings.readChat({ extra_body: "dummy" })).toEqual({ settings: {}, unread: ["extra_body"] })
  })

  it("lists each key it doesn't read, or whose value it can't, and takes null as absent", () => {
    const read = Settings.readChat({
      temperature: 0,
      max_tokens: 256,
      max_completion_tokens: 128,
      seed: 7,
      service_tier: "flex",
      extra_body: { dummy_option: true },
      reasoning_effort: "extreme",
      response_format: { type: "json_schema", json_schema: { name: "has spaces", schema } },
      top_p: null
    })

    expect(read).toEqual({
      settings: { temperature: 0, maxTokens: 256 },
      unread: [
        "extra_body.dummy_option",
        "max_completion_tokens",
        "seed",
        "service_tier",
        "reasoning_effort",
        "response_format"
      ]
    })
  })
})

describe("Settings.readMessages", () => {
  it("reads each of Anthropic's spellings", () => {
    const cases = [
      [{ thinking: { type: "disabled" } }, { reasoning: Reasoning.cases.Off.make({}) }],
      [{ thinking: { type: "adaptive" } }, { reasoning: Reasoning.cases.Auto.make({}) }],
      [{ thinking: { type: "enabled", budget_tokens: 2048 } }, {
        reasoning: Reasoning.cases.Budget.make({ tokens: Tokens.TokenCount.make(2048) })
      }],
      [{ output_config: { effort: "max" } }, { reasoning: effort("max") }],
      [{ thinking: { type: "adaptive" }, output_config: { effort: "low" } }, { reasoning: effort("low") }],
      [{ output_config: { format: { type: "json_schema", schema } } }, { output: json(undefined, true) }],
      [{ tool_choice: { type: "auto" } }, { toolChoice: { mode: ToolMode.cases.Auto.make({}) } }],
      [{ tool_choice: { type: "any" } }, { toolChoice: { mode: ToolMode.cases.Required.make({}) } }],
      [{ tool_choice: { type: "none" } }, { toolChoice: { mode: ToolMode.cases.None.make({}) } }],
      [{ tool_choice: { type: "tool", name: "get_order", disable_parallel_tool_use: true } }, {
        toolChoice: { mode: getOrder, parallel: false }
      }],
      [{ tool_choice: { type: "auto", disable_parallel_tool_use: false } }, {
        toolChoice: { mode: ToolMode.cases.Auto.make({}), parallel: true }
      }],
      [{ max_tokens: 1024, temperature: 1, top_p: 0.5, top_k: 5 }, {
        maxTokens: 1024,
        temperature: 1,
        topP: 0.5,
        topK: 5
      }],
      [{ stop_sequences: ["END"] }, { stop: ["END"] }]
    ] as const

    for (const [keys, settings] of cases) {
      expect(Settings.readMessages(keys), JSON.stringify(keys)).toEqual({ settings, unread: [] })
    }
  })

  it("lists each key it doesn't read, an output_config key by its path, and an effort beside a thinking budget", () => {
    const read = Settings.readMessages({
      max_tokens: 64,
      service_tier: "auto",
      thinking: { type: "enabled", budget_tokens: 1024 },
      output_config: { effort: "high", dummy_option: true },
      tool_choice: { type: "sometimes" }
    })

    expect(read).toEqual({
      settings: { maxTokens: 64, reasoning: Reasoning.cases.Budget.make({ tokens: Tokens.TokenCount.make(1024) }) },
      unread: ["service_tier", "tool_choice", "output_config.effort", "output_config.dummy_option"]
    })
    expect(Settings.readMessages({ thinking: { type: "disabled" }, output_config: { effort: "low" } })).toEqual({
      settings: { reasoning: Reasoning.cases.Off.make({}) },
      unread: ["output_config.effort"]
    })
  })
})

describe("Settings' readers, on a nested key they don't read", () => {
  it("list the whole key it sits in as unread, rather than read it without, Chat's named by the nested key's path", () => {
    const cases = [
      [Settings.readChat, {
        response_format: { type: "json_schema", json_schema: { name: "verdict", schema, description: "dummy" } }
      }, ["response_format.json_schema.description"]],
      [Settings.readChat, { tool_choice: { type: "function", function: { name: "get_order", dummy: true } } }, [
        "tool_choice.function.dummy"
      ]],
      [Settings.readChat, { reasoning: { effort: "high", exclude: true } }, ["reasoning.exclude"]],
      [Settings.readChat, {
        extra_body: { tool_choice: { type: "function", function: { name: "get_order" }, dummy: null } }
      }, [
        "extra_body.tool_choice.dummy"
      ]],
      [Settings.readChat, { reasoning: { effort: "high", max_tokens: 64 } }, ["reasoning"]],
      [Settings.readMessages, { thinking: { type: "enabled", budget_tokens: 1024, display: "omitted" } }, ["thinking"]],
      [Settings.readMessages, { output_config: { format: { type: "json_schema", schema, dummy: true } } }, [
        "output_config.format"
      ]],
      [Settings.readMessages, { tool_choice: { type: "any", dummy: true } }, ["tool_choice"]]
    ] as const

    for (const [read, keys, unread] of cases) {
      expect(read(keys), JSON.stringify(keys)).toEqual({ settings: {}, unread })
    }
  })
})

const decodeMessages = Schema.decodeSync(Messages.Request)

describe("Settings.ofCall", () => {
  it("reads a recorded call's sampling in the format its endpoint names", () => {
    const chat = Settings.ofCall({
      endpoint: "/chat/completions",
      sampling: Option.getOrThrow(Chat.parseSampling({ model: "dummy", messages: [], max_completion_tokens: 32 }))
    })

    const messages = Settings.ofCall({
      endpoint: "/v1/messages",
      sampling: Option.getOrThrow(Anthropic.parseSampling(decodeMessages({
        model: "dummy",
        max_tokens: 32,
        messages: [],
        thinking: { type: "adaptive" },
        output_config: { effort: "high", format: { type: "json_schema", schema } }
      })))
    })

    expect(chat).toEqual({ settings: { maxTokens: 32 }, unread: [] })
    expect(messages).toEqual({
      settings: { maxTokens: 32, reasoning: effort("high"), output: json(undefined, true) },
      unread: []
    })
  })

  it("reads an OTLP-ingested call's sampling using chat format", () => {
    const otlp = Settings.ofCall({
      endpoint: "otlp",
      sampling: {
        temperature: 0.4,
        top_p: 0.9,
        top_k: 40,
        max_tokens: 256,
        reasoning_effort: "high",
        stop: ["END"],
        tool_choice: "auto",
        parallel_tool_calls: false
      }
    })

    expect(otlp).toEqual({
      settings: {
        temperature: 0.4,
        topP: 0.9,
        topK: 40,
        maxTokens: 256,
        reasoning: effort("high"),
        stop: ["END"],
        toolChoice: { mode: ToolMode.cases.Auto.make({}), parallel: false }
      },
      unread: []
    })

    expect(Settings.ofCall({ endpoint: "otlp", sampling: { temperature: 0.5, custom_flag: true } })).toEqual({
      settings: { temperature: 0.5 },
      unread: ["custom_flag"]
    })
  })

  it("reads none of a call over another endpoint, or none", () => {
    const sampling = { top_k: 40, reasoning_effort: "high" }

    expect(Settings.ofCall({ endpoint: "/responses", sampling })).toEqual({
      settings: {},
      unread: ["top_k", "reasoning_effort"]
    })
    expect(Settings.ofCall({})).toEqual({ settings: {}, unread: [] })
  })

  it("leaves a recorded Messages effort unread when its output_config isn't an object to put it back in", () => {
    const sampling = { reasoning_effort: "high", output_config: "dummy" }

    expect(Settings.ofCall({ endpoint: "/v1/messages", sampling })).toEqual({
      settings: {},
      unread: ["reasoning_effort", "output_config"]
    })
  })
})

const VARIANTS: ReadonlyArray<Settings.Settings> = [
  { reasoning: Reasoning.cases.Off.make({}) },
  { reasoning: Reasoning.cases.Auto.make({}) },
  { reasoning: effort("none") },
  { reasoning: effort("high") },
  { reasoning: Reasoning.cases.Budget.make({ tokens: Tokens.TokenCount.make(2048) }) },
  { output: json("verdict", true) },
  { output: json(undefined, false) },
  { output: Output.cases.JsonObject.make({}) },
  { toolChoice: { mode: ToolMode.cases.Auto.make({}) } },
  { toolChoice: { mode: ToolMode.cases.None.make({}), parallel: true } },
  { toolChoice: { mode: ToolMode.cases.Required.make({}), parallel: false } },
  { toolChoice: { mode: getOrder } },
  { toolChoice: { parallel: true } },
  { maxTokens: Tokens.TokenCount.make(256), temperature: 0.2, topP: 0.9, topK: 40, stop: ["END"] }
]

const EVERY: Required<Settings.Settings> = {
  reasoning: effort("high"),
  output: json("verdict", true),
  toolChoice: { mode: getOrder, parallel: false },
  maxTokens: Tokens.TokenCount.make(256),
  temperature: 0.2,
  topP: 0.9,
  topK: 40,
  stop: ["END"]
}

describe("Settings' fields", () => {
  it("each need a capability, and each is written in Chat's spelling", () => {
    for (const key of Record.keys(Settings.Settings.fields)) {
      const only: Settings.Settings = { [key]: EVERY[key] }

      expect(Settings.fit(only, []).dropped, key).not.toEqual([])
      expect(Settings.toChat(only), key).not.toEqual({})
    }
  })
})

describe("Settings.toChat", () => {
  it("writes settings that readChat, and a recorded Chat call, read back as they were", () => {
    for (const settings of VARIANTS) {
      const sampling = Settings.toChat(settings)

      expect(Settings.readChat(sampling), JSON.stringify(settings)).toEqual({ settings, unread: [] })
      expect(Settings.ofCall({ endpoint: "/chat/completions", sampling }), JSON.stringify(settings)).toEqual({
        settings,
        unread: []
      })
    }
  })
})

const capability = (name: string) => Settings.CapabilityName.make(name)

describe("Settings.needed", () => {
  it("names each capability a setting is written in, a tool choice's mode and parallel apart", () => {
    expect(Settings.needed({
      reasoning: Settings.Reasoning.cases.Off.make({}),
      toolChoice: { mode: Settings.ToolMode.cases.None.make({}), parallel: false },
      output: Settings.Output.cases.JsonObject.make({}),
      topK: 5
    })).toEqual(["reasoning.off", "output.jsonObject", "toolChoice.none", "toolChoice", "toolChoice.parallel", "topK"])
    expect(Settings.needed({})).toEqual([])
  })
})

describe("Settings.untakenReasoning", () => {
  it("names a reasoning in a style the supply doesn't take, and nothing else, nor anything when what it takes is unknown", () => {
    const budgetOnly = [Settings.capability("reasoning.budget"), Settings.capability("temperature")]
    const settings = { reasoning: effort("high"), temperature: 0.5, toolChoice: { mode: getOrder } }

    expect(Settings.untakenReasoning(settings, Option.some(budgetOnly))).toEqual(["reasoning.effort"])
    expect(Settings.untakenReasoning({ ...settings, reasoning: undefined }, Option.some(budgetOnly))).toEqual([])
    expect(Settings.untakenReasoning(settings, Option.none())).toEqual([])
  })
})

describe("Settings.fit", () => {
  const limits = { maxTokens: Tokens.TokenCount.make(64), temperature: 0.5 }

  const cases: ReadonlyArray<readonly [string, Settings.Settings, Settings.Settings]> = [
    ["reasoning.effort", { ...limits, reasoning: effort("high") }, limits],
    ["reasoning.effort", { ...limits, reasoning: Reasoning.cases.Auto.make({}) }, limits],
    ["reasoning.effort", { ...limits, reasoning: effort("none") }, limits],
    ["reasoning.budget", {
      ...limits,
      reasoning: Reasoning.cases.Budget.make({ tokens: Tokens.TokenCount.make(2048) })
    }, limits],
    ["reasoning.off", { ...limits, reasoning: Reasoning.cases.Off.make({}) }, limits],
    ["output.json", { ...limits, output: json("verdict", true) }, limits],
    ["output.jsonObject", { ...limits, output: Output.cases.JsonObject.make({}) }, limits],
    ["toolChoice", { ...limits, toolChoice: { mode: getOrder, parallel: false } }, {
      ...limits,
      toolChoice: { parallel: false }
    }],
    ["toolChoice", { ...limits, toolChoice: { mode: ToolMode.cases.Required.make({}) } }, limits],
    ["toolChoice.parallel", { ...limits, toolChoice: { mode: getOrder, parallel: false } }, {
      ...limits,
      toolChoice: { mode: getOrder }
    }],
    ["toolChoice.parallel", { ...limits, toolChoice: { parallel: true } }, limits],
    ["maxTokens", { ...limits, topK: 40 }, { temperature: 0.5, topK: 40 }],
    ["temperature", { ...limits, topK: 40 }, { maxTokens: limits.maxTokens, topK: 40 }],
    ["topP", { ...limits, topP: 0.9 }, limits],
    ["topK", { ...limits, topK: 40 }, limits],
    ["stop", { ...limits, stop: ["END"] }, limits]
  ]

  const all = [...new Set([...cases.map(([name]) => name), "toolChoice.none"])].map(capability)

  it("leaves out only the part a capability the supply doesn't take is needed for, and names it", () => {
    for (const [name, settings, without] of cases) {
      const takes = all.filter((each) => each !== name)

      expect(Settings.fit(settings, takes), `${name}: ${JSON.stringify(settings)}`).toEqual({
        sent: without,
        dropped: [name]
      })
      expect(Settings.fit(settings, all), `${name}: ${JSON.stringify(settings)}`).toEqual({
        sent: settings,
        dropped: []
      })
    }
  })

  it("leaves out a tool choice of none for a supply that can't say none, or the more particular when it takes neither", () => {
    const none = { toolChoice: { mode: ToolMode.cases.None.make({}), parallel: true } }
    const withoutNone = all.filter((each) => each !== "toolChoice.none")

    expect(Settings.fit(none, withoutNone)).toEqual({
      sent: { toolChoice: { parallel: true } },
      dropped: ["toolChoice.none"]
    })
    expect(Settings.fit(none, withoutNone.filter((each) => each !== "toolChoice"))).toEqual({
      sent: { toolChoice: { parallel: true } },
      dropped: ["toolChoice.none"]
    })
    expect(Settings.fit(none, all.filter((each) => each !== "toolChoice"))).toEqual({
      sent: { toolChoice: { parallel: true } },
      dropped: ["toolChoice"]
    })
  })

  it("takes nothing for a name it doesn't know, and leaves out every part for a supply that takes nothing", () => {
    const settings = { ...limits, reasoning: effort("high"), stop: ["END"] }

    expect(Settings.fit(settings, [capability("dummy.capability")])).toEqual({
      sent: {},
      dropped: ["reasoning.effort", "maxTokens", "temperature", "stop"]
    })
  })
})

describe("Settings.without", () => {
  it("drops the same fields as fit's dropped list across every setting variant, and ignores unknown names", () => {
    const partial = [Settings.capability("temperature"), Settings.capability("output.json")]

    for (const settings of VARIANTS) {
      const fitted = Settings.fit(settings, partial)

      expect(Settings.without(settings, fitted.dropped), JSON.stringify(settings)).toEqual(fitted.sent)
    }

    const sample = { temperature: 0.2, reasoning: effort("high") }
    expect(Settings.without(sample, [capability("dummy.unknown")])).toEqual(sample)
  })
})

describe("ClientRequest.stripChatCapabilities", () => {
  const allCapabilities = [
    ...new Set([
      ...VARIANTS.flatMap((settings) => Settings.fit(settings, []).dropped),
      ...Settings.fit(EVERY, []).dropped,
      Settings.capability("toolChoice.none")
    ])
  ]

  const samplingFields = Struct.omit(Settings.ChatSampling.fields, ["extra_body"])
  const SamplingObject = Schema.Struct(samplingFields)
  const TakesSubset = Schema.Array(Schema.Literals(allCapabilities))
  const decodeJsonObject = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject))

  const asJsonObject = (value: typeof SamplingObject.Type): Schema.JsonObject => decodeJsonObject(JSON.stringify(value))

  it("maps every non-extra_body key of Settings.ChatSampling to at least one capability", () => {
    const mapped = new Set(Settings.chatKeysFor(allCapabilities))

    for (const key of Record.keys(samplingFields)) {
      expect(mapped.has(key), key).toBe(true)
    }
  })

  it.prop(
    "preserves every non-dropped and unread key while matching Settings.fit and Settings.without on every generated sampling combination",
    { sampling: SamplingObject, extra: SamplingObject, takes: TakesSubset },
    ({ extra, sampling, takes }) => {
      const top = asJsonObject(sampling)
      const extraBody: Schema.JsonObject = { ...asJsonObject(extra), custom_key: "keep" }

      const chat = Schema.decodeUnknownSync(ChatCompletions.Request)({
        ...top,
        model: Ids.ModelName.make("dummy/model"),
        messages: [{ role: "user", content: "hi" }],
        response_format: top["response_format"] ?? { type: "text" },
        extra_body: extraBody
      })

      const read = Settings.readChat(chat)
      const fitted = Settings.fit(read.settings, takes)
      const stripped = ClientRequest.stripChatCapabilities(chat, fitted.dropped)
      const droppedKeys = new Set(Settings.chatKeysFor(fitted.dropped))

      expect(Settings.readChat(stripped).settings).toEqual(fitted.sent)
      expect(Settings.without(read.settings, fitted.dropped)).toEqual(fitted.sent)

      for (const key of droppedKeys) {
        expect(stripped).not.toHaveProperty(key)

        if (Wire.isJsonObject(stripped["extra_body"])) {
          expect(stripped["extra_body"]).not.toHaveProperty(key)
        }
      }

      for (const [key, value] of Object.entries(chat)) {
        if (key === "extra_body" || droppedKeys.has(key)) continue
        expect(stripped[key], key).toEqual(value)
      }

      expect(Wire.isJsonObject(stripped["extra_body"]) && stripped["extra_body"]["custom_key"]).toBe("keep")
    }
  )
})
