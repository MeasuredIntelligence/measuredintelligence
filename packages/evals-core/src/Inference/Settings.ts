import { Array as Arr, Match, Option, Predicate, Record, Result, Schema, Struct } from "effect"
import * as Tool from "../internal/verifiersTool.ts"
import type { ModelCall } from "../Verifiers/ModelCall.ts"
import type { Sampling } from "../Verifiers/Sampling.ts"
import * as Wire from "../Wire.ts"
import { CapabilityName, SamplingKey } from "./Capabilities.ts"
import { Effort } from "./Effort.ts"
import * as Tokens from "./Tokens.ts"

export { CapabilityName, SamplingKey } from "./Capabilities.ts"

export { Effort } from "./Effort.ts"

export const Reasoning = Schema.TaggedUnion({
  Off: {},
  Auto: {},
  Effort: { level: Effort },
  Budget: { tokens: Tokens.TokenCount }
}).annotate({ identifier: "SettingsReasoning" })

export type Reasoning = typeof Reasoning.Type

// OpenAI's rule for a json_schema name: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
export const OutputName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)).pipe(
  Schema.brand("OutputName")
).annotate({ identifier: "SettingsOutputName" })

export type OutputName = typeof OutputName.Type

export const DEFAULT_OUTPUT_NAME = OutputName.make("output")

export const JsonSchema = Schema.JsonObject.pipe(Schema.brand("JsonSchema")).annotate({
  identifier: "SettingsJsonSchema"
})

export type JsonSchema = typeof JsonSchema.Type

export const Output = Schema.TaggedUnion({
  Json: { name: Schema.optional(OutputName), schema: JsonSchema, strict: Schema.Boolean },
  JsonObject: {}
}).annotate({ identifier: "SettingsOutput" })

export type Output = typeof Output.Type

export const ToolMode = Schema.TaggedUnion({
  Auto: {},
  None: {},
  Required: {},
  Tool: { name: Tool.Name }
}).annotate({ identifier: "SettingsToolMode" })

export type ToolMode = typeof ToolMode.Type

const ToolChoice = Schema.Struct({
  mode: Schema.optional(ToolMode),
  parallel: Schema.optional(Schema.Boolean)
}).annotate({ identifier: "SettingsToolChoice" })

type ToolChoice = typeof ToolChoice.Type

export const Settings = Schema.Struct({
  reasoning: Schema.optional(Reasoning),
  output: Schema.optional(Output),
  toolChoice: Schema.optional(ToolChoice),
  maxTokens: Schema.optional(Tokens.TokenCount),
  temperature: Schema.optional(Schema.Finite),
  topP: Schema.optional(Schema.Finite),
  topK: Schema.optional(Schema.Int),
  stop: Schema.optional(Schema.Array(Schema.String))
}).annotate({ identifier: "Settings" })

export type Settings = typeof Settings.Type

export interface Read {
  readonly settings: Settings
  readonly unread: ReadonlyArray<SamplingKey>
}

type Keys = { readonly [key: string]: Schema.Json }

const at = <A>(keys: Keys, key: string, schema: Schema.Decoder<A>): Option.Option<A> =>
  Option.flatMap(
    Option.fromNullishOr(keys[key]),
    Schema.decodeUnknownOption(schema, { onExcessProperty: "error" })
  )

const unreadOf = (
  keys: Keys,
  read: Readonly<Record<string, boolean>>,
  prefix = ""
): ReadonlyArray<SamplingKey> =>
  Record.keys(keys).flatMap((key) =>
    keys[key] === null || read[key] === true ? [] : [SamplingKey.make(`${prefix}${key}`)]
  )

const Stop = Schema.Union([Schema.String, Schema.Array(Schema.String)])

const stopOf = (stop: string | ReadonlyArray<string>): ReadonlyArray<string> => Predicate.isString(stop) ? [stop] : stop

const ChatFormat = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("json_schema"),
    json_schema: Schema.Struct({
      name: Schema.optionalKey(OutputName),
      schema: JsonSchema,
      strict: Schema.optionalKey(Schema.NullOr(Schema.Boolean))
    })
  }),
  Schema.Struct({ type: Schema.Literals(["json_object", "text"]) })
])

const ReasoningObject = Schema.Union([
  Schema.Struct({ effort: Effort }),
  Schema.Struct({ max_tokens: Tokens.TokenCount }),
  Schema.Struct({ enabled: Schema.Boolean })
])

const reasoningObjectOf = (asked: typeof ReasoningObject.Type): Reasoning => {
  if ("effort" in asked) return Reasoning.cases.Effort.make({ level: asked.effort })

  if ("max_tokens" in asked) return Reasoning.cases.Budget.make({ tokens: asked.max_tokens })

  return asked.enabled ? Reasoning.cases.Auto.make({}) : Reasoning.cases.Off.make({})
}

export const wireKeys = (keys: Keys): Keys => {
  const extra = at(keys, "extra_body", Schema.JsonObject)

  return Option.match(extra, {
    onNone: () => keys,
    onSome: (flattened) => ({ ...flattened, ...Struct.omit(keys, ["extra_body"]) })
  })
}

const CHAT_MODES = {
  auto: ToolMode.cases.Auto.make({}),
  none: ToolMode.cases.None.make({}),
  required: ToolMode.cases.Required.make({})
}

const ChatToolChoice = Schema.Union([
  Schema.Literals(Record.keys(CHAT_MODES)),
  Schema.Struct({ type: Schema.Literal("function"), function: Schema.Struct({ name: Tool.Name }) })
])

export const ChatSampling = Schema.Struct({
  reasoning_effort: Schema.optionalKey(Effort),
  reasoning: Schema.optionalKey(ReasoningObject),
  response_format: Schema.optionalKey(ChatFormat),
  tool_choice: Schema.optionalKey(ChatToolChoice),
  parallel_tool_calls: Schema.optionalKey(Schema.Boolean),
  max_tokens: Schema.optionalKey(Tokens.TokenCount),
  max_completion_tokens: Schema.optionalKey(Tokens.TokenCount),
  temperature: Schema.optionalKey(Schema.Finite),
  top_p: Schema.optionalKey(Schema.Finite),
  top_k: Schema.optionalKey(Schema.Int),
  stop: Schema.optionalKey(Stop),
  extra_body: Schema.optionalKey(Schema.JsonObject)
}).annotate({ identifier: "SettingsChatSampling" })

const chat = ChatSampling.fields

const isChatKey = (key: string): key is keyof typeof chat => Object.hasOwn(chat, key)

const unreadPaths = (keys: Keys, key: string): ReadonlyArray<string> => {
  if (!isChatKey(key)) return [key]
  const decoded = Schema.decodeUnknownResult(chat[key].schema, { onExcessProperty: "error", errors: "all" })(keys[key])

  return Result.match(decoded, {
    onSuccess: () => [key],
    onFailure: ({ issue }) =>
      Option.match(Wire.undeclared(issue), {
        onNone: () => [key],
        onSome: (undeclared) => undeclared.map(({ path }) => `${key}.${path}`)
      })
  })
}

const toolChoiceOf = (mode: Option.Option<ToolMode>, parallel: Option.Option<boolean>): Option.Option<ToolChoice> =>
  Option.isNone(mode) && Option.isNone(parallel)
    ? Option.none()
    : Option.some({ mode: Option.getOrUndefined(mode), parallel: Option.getOrUndefined(parallel) })

export const readChat = (sent: Keys): Read => {
  const keys = wireKeys(sent)
  const effort = at(keys, "reasoning_effort", chat.reasoning_effort.schema)
  const reasoning = Option.filter(at(keys, "reasoning", chat.reasoning.schema), () => Option.isNone(effort))
  const format = at(keys, "response_format", chat.response_format.schema)
  const choice = at(keys, "tool_choice", chat.tool_choice.schema)
  const parallel = at(keys, "parallel_tool_calls", chat.parallel_tool_calls.schema)
  const maxTokens = at(keys, "max_tokens", chat.max_tokens.schema)
  const temperature = at(keys, "temperature", chat.temperature.schema)
  const topP = at(keys, "top_p", chat.top_p.schema)
  const topK = at(keys, "top_k", chat.top_k.schema)
  const stop = at(keys, "stop", chat.stop.schema)

  const maxCompletionTokens = Option.filter(
    at(keys, "max_completion_tokens", chat.max_completion_tokens.schema),
    (tokens) => Option.match(maxTokens, { onNone: () => true, onSome: (set) => set === tokens })
  )

  const output = Option.flatMap(format, (asked): Option.Option<Output> => {
    if (asked.type === "json_schema") {
      return Option.some(Output.cases.Json.make({ ...asked.json_schema, strict: asked.json_schema.strict ?? false }))
    }

    return asked.type === "json_object" ? Option.some(Output.cases.JsonObject.make({})) : Option.none()
  })

  const mode = Option.map(
    choice,
    (asked) => Predicate.isString(asked) ? CHAT_MODES[asked] : ToolMode.cases.Tool.make({ name: asked.function.name })
  )

  return {
    settings: {
      reasoning: Option.getOrUndefined(
        Option.orElse(
          Option.map(effort, (level) => Reasoning.cases.Effort.make({ level })),
          () => Option.map(reasoning, reasoningObjectOf)
        )
      ),
      output: Option.getOrUndefined(output),
      toolChoice: Option.getOrUndefined(toolChoiceOf(mode, parallel)),
      maxTokens: Option.getOrUndefined(Option.orElse(maxTokens, () => maxCompletionTokens)),
      temperature: Option.getOrUndefined(temperature),
      topP: Option.getOrUndefined(topP),
      topK: Option.getOrUndefined(topK),
      stop: Option.getOrUndefined(Option.map(stop, stopOf))
    },
    unread: unreadOf(keys, {
      reasoning_effort: Option.isSome(effort),
      reasoning: Option.isSome(reasoning),
      response_format: Option.isSome(format),
      tool_choice: Option.isSome(choice),
      parallel_tool_calls: Option.isSome(parallel),
      max_tokens: Option.isSome(maxTokens),
      max_completion_tokens: Option.isSome(maxCompletionTokens),
      temperature: Option.isSome(temperature),
      top_p: Option.isSome(topP),
      top_k: Option.isSome(topK),
      stop: Option.isSome(stop)
    }).flatMap((key) =>
      unreadPaths(keys, key).map((path) => SamplingKey.make(Object.hasOwn(sent, key) ? path : `extra_body.${path}`))
    )
  }
}

const Thinking = Schema.Union([
  Schema.Struct({ type: Schema.Literals(["disabled", "adaptive"]) }),
  Schema.Struct({ type: Schema.Literal("enabled"), budget_tokens: Tokens.TokenCount })
])

const MessagesFormat = Schema.Struct({ type: Schema.Literal("json_schema"), schema: JsonSchema })

const MESSAGES_MODES = {
  auto: ToolMode.cases.Auto.make({}),
  any: ToolMode.cases.Required.make({}),
  none: ToolMode.cases.None.make({})
}

const disableParallel = { disable_parallel_tool_use: Schema.optionalKey(Schema.NullOr(Schema.Boolean)) }

const MessagesToolChoice = Schema.Union([
  Schema.Struct({ type: Schema.Literals(Record.keys(MESSAGES_MODES)), ...disableParallel }),
  Schema.Struct({ type: Schema.Literal("tool"), name: Tool.Name, ...disableParallel })
])

export const readMessages = (keys: Keys): Read => {
  const thinking = at(keys, "thinking", Thinking)
  const config = at(keys, "output_config", Schema.JsonObject)
  const configKeys = Option.getOrElse(config, (): Keys => ({}))
  const format = at(configKeys, "format", MessagesFormat)
  const choice = at(keys, "tool_choice", MessagesToolChoice)
  const maxTokens = at(keys, "max_tokens", Tokens.TokenCount)
  const temperature = at(keys, "temperature", Schema.Finite)
  const topP = at(keys, "top_p", Schema.Finite)
  const topK = at(keys, "top_k", Schema.Int)
  const stop = at(keys, "stop_sequences", Stop)

  const thought = Option.map(thinking, (asked): Reasoning =>
    Match.value(asked).pipe(
      Match.discriminatorsExhaustive("type")({
        disabled: () => Reasoning.cases.Off.make({}),
        adaptive: () => Reasoning.cases.Auto.make({}),
        enabled: ({ budget_tokens }) => Reasoning.cases.Budget.make({ tokens: budget_tokens })
      })
    ))

  const effort = Option.filter(
    at(configKeys, "effort", Effort),
    () => Option.match(thought, { onNone: () => true, onSome: Reasoning.guards.Auto })
  )

  const mode = Option.map(
    choice,
    (asked) => asked.type === "tool" ? ToolMode.cases.Tool.make({ name: asked.name }) : MESSAGES_MODES[asked.type]
  )

  const parallel = Option.flatMap(
    choice,
    ({ disable_parallel_tool_use }) =>
      Option.map(Option.fromNullishOr(disable_parallel_tool_use), (disabled) => !disabled)
  )

  return {
    settings: {
      reasoning: Option.getOrUndefined(
        Option.orElse(Option.map(effort, (level) => Reasoning.cases.Effort.make({ level })), () => thought)
      ),
      output: Option.getOrUndefined(
        Option.map(format, ({ schema }) => Output.cases.Json.make({ schema, strict: true }))
      ),
      toolChoice: Option.getOrUndefined(toolChoiceOf(mode, parallel)),
      maxTokens: Option.getOrUndefined(maxTokens),
      temperature: Option.getOrUndefined(temperature),
      topP: Option.getOrUndefined(topP),
      topK: Option.getOrUndefined(topK),
      stop: Option.getOrUndefined(Option.map(stop, stopOf))
    },
    unread: [
      ...unreadOf(keys, {
        thinking: Option.isSome(thinking),
        output_config: Option.isSome(config),
        tool_choice: Option.isSome(choice),
        max_tokens: Option.isSome(maxTokens),
        temperature: Option.isSome(temperature),
        top_p: Option.isSome(topP),
        top_k: Option.isSome(topK),
        stop_sequences: Option.isSome(stop)
      }),
      ...unreadOf(configKeys, { effort: Option.isSome(effort), format: Option.isSome(format) }, "output_config.")
    ]
  }
}

// verifiers lifts `output_config.effort` to `reasoning_effort` when it records a Messages call:
// https://github.com/PrimeIntellect-ai/verifiers/blob/ebb526dfb715fadb2b91405535503e2d4bb6a6c3/verifiers/v1/dialects/anthropic.py#L643-L655
const unlifted = (sampling: Keys) => {
  const { output_config: config, reasoning_effort: effort, ...rest } = sampling

  if (effort == null) return sampling

  if (config == null) return { ...rest, output_config: { effort } }

  return Option.match(at(sampling, "output_config", Schema.JsonObject), {
    onNone: () => sampling,
    onSome: (kept) => ({ ...rest, output_config: { ...kept, effort } })
  })
}

export const ofCall = (call: ModelCall): Read => {
  const sampling: Keys = call.sampling ?? {}
  const endpoint = call.endpoint ?? ""

  if (endpoint.endsWith("/chat/completions")) return readChat(sampling)

  if (endpoint.endsWith("/messages")) return readMessages(unlifted(sampling))

  if (endpoint === "otlp") return readChat(sampling)

  return { settings: {}, unread: unreadOf(sampling, {}) }
}

const chatReasoningOf = (
  reasoning: Reasoning
): { readonly effort: Effort | undefined; readonly object: Schema.Json | undefined } =>
  Match.valueTags(reasoning, {
    Off: () => ({ effort: undefined, object: { enabled: false } }),
    Auto: () => ({ effort: undefined, object: { enabled: true } }),
    Effort: ({ level }) => ({ effort: level, object: undefined }),
    Budget: ({ tokens }) => ({ effort: undefined, object: { max_tokens: tokens } })
  })

const chatFormatOf = (output: Output): Schema.Json =>
  Match.valueTags(output, {
    Json: ({ name, schema, strict }) => ({
      type: "json_schema",
      json_schema: Wire.compact<Keys>({ name, schema, strict })
    }),
    JsonObject: () => ({ type: "json_object" })
  })

const chatToolChoiceOf = (mode: ToolMode): Schema.Json =>
  Match.valueTags(mode, {
    Auto: () => "auto",
    None: () => "none",
    Required: () => "required",
    Tool: ({ name }) => ({ type: "function", function: { name } })
  })

export const toChat = (settings: Settings): Sampling => {
  const { maxTokens, output, reasoning, stop, temperature, toolChoice, topK, topP } = settings
  const reasons = reasoning === undefined ? undefined : chatReasoningOf(reasoning)

  return Wire.compact<Sampling>({
    reasoning_effort: reasons?.effort,
    extra_body: reasons?.object === undefined ? undefined : { reasoning: reasons.object },
    response_format: output === undefined ? undefined : chatFormatOf(output),
    tool_choice: toolChoice?.mode === undefined ? undefined : chatToolChoiceOf(toolChoice.mode),
    parallel_tool_calls: toolChoice?.parallel,
    max_tokens: maxTokens,
    temperature,
    top_p: topP,
    top_k: topK,
    stop
  })
}

interface Capability {
  readonly needs: (settings: Settings) => boolean
  readonly without: (settings: Settings) => Settings
  readonly chatKeys: ReadonlyArray<keyof typeof ChatSampling.fields>
}

const withToolChoice = (settings: Settings, next: ToolChoice): Settings =>
  next.mode === undefined && next.parallel === undefined
    ? Struct.omit(settings, ["toolChoice"])
    : { ...settings, toolChoice: next }

const omitting = (key: keyof Settings) => (settings: Settings): Settings => Struct.omit(settings, [key])

const reasoningCapability: Record<Reasoning["_tag"], "reasoning.effort" | "reasoning.budget" | "reasoning.off"> = {
  Effort: "reasoning.effort",
  Auto: "reasoning.effort",
  Budget: "reasoning.budget",
  Off: "reasoning.off"
}

const outputCapability: Record<Output["_tag"], "output.json" | "output.jsonObject"> = {
  Json: "output.json",
  JsonObject: "output.jsonObject"
}

const isToolChoiceNone: Record<ToolMode["_tag"], boolean> = {
  None: true,
  Auto: false,
  Required: false,
  Tool: false
}

const capabilities = {
  "reasoning.effort": {
    needs: ({ reasoning }) => reasoning !== undefined && reasoningCapability[reasoning._tag] === "reasoning.effort",
    without: omitting("reasoning"),
    chatKeys: ["reasoning_effort", "reasoning"]
  },
  "reasoning.budget": {
    needs: ({ reasoning }) => reasoning !== undefined && reasoningCapability[reasoning._tag] === "reasoning.budget",
    without: omitting("reasoning"),
    chatKeys: ["reasoning_effort", "reasoning"]
  },
  "reasoning.off": {
    needs: ({ reasoning }) => reasoning !== undefined && reasoningCapability[reasoning._tag] === "reasoning.off",
    without: omitting("reasoning"),
    chatKeys: ["reasoning_effort", "reasoning"]
  },
  "output.json": {
    needs: ({ output }) => output !== undefined && outputCapability[output._tag] === "output.json",
    without: omitting("output"),
    chatKeys: ["response_format"]
  },
  "output.jsonObject": {
    needs: ({ output }) => output !== undefined && outputCapability[output._tag] === "output.jsonObject",
    without: omitting("output"),
    chatKeys: ["response_format"]
  },
  "toolChoice.none": {
    needs: ({ toolChoice }) => toolChoice?.mode !== undefined && isToolChoiceNone[toolChoice.mode._tag],
    without: (settings) => withToolChoice(settings, { parallel: settings.toolChoice?.parallel }),
    chatKeys: ["tool_choice"]
  },
  "toolChoice": {
    needs: ({ toolChoice }) => toolChoice?.mode !== undefined,
    without: (settings) => withToolChoice(settings, { parallel: settings.toolChoice?.parallel }),
    chatKeys: ["tool_choice"]
  },
  "toolChoice.parallel": {
    needs: ({ toolChoice }) => toolChoice?.parallel !== undefined,
    without: (settings) => withToolChoice(settings, { mode: settings.toolChoice?.mode }),
    chatKeys: ["parallel_tool_calls"]
  },
  "maxTokens": {
    needs: ({ maxTokens }) => maxTokens !== undefined,
    without: omitting("maxTokens"),
    chatKeys: ["max_tokens", "max_completion_tokens"]
  },
  "temperature": {
    needs: ({ temperature }) => temperature !== undefined,
    without: omitting("temperature"),
    chatKeys: ["temperature"]
  },
  "topP": { needs: ({ topP }) => topP !== undefined, without: omitting("topP"), chatKeys: ["top_p"] },
  "topK": { needs: ({ topK }) => topK !== undefined, without: omitting("topK"), chatKeys: ["top_k"] },
  "stop": { needs: ({ stop }) => stop !== undefined, without: omitting("stop"), chatKeys: ["stop"] }
} satisfies Record<string, Capability>

export const capability = (name: keyof typeof capabilities): CapabilityName => CapabilityName.make(name)

export const imageInput: CapabilityName = CapabilityName.make("input.image")

export const imageUrlInput: CapabilityName = CapabilityName.make("input.image.url")

export const zeroRetention: CapabilityName = CapabilityName.make("retention.none")

export const effortLevel = (level: Effort): CapabilityName => CapabilityName.make(`reasoning.effort.${level}`)

export const needed = (settings: Settings): ReadonlyArray<CapabilityName> =>
  Record.toEntries(capabilities).flatMap(([name, { needs }]: readonly [string, Capability]) =>
    needs(settings) ? [CapabilityName.make(name)] : []
  )

export const untakenReasoning = (
  settings: Settings,
  takes: Option.Option<ReadonlyArray<CapabilityName>>
): ReadonlyArray<CapabilityName> =>
  Option.match(takes, {
    onNone: () => [],
    onSome: (taken) => needed({ reasoning: settings.reasoning }).filter((name) => !taken.includes(name))
  })

export interface Fitted {
  readonly sent: Settings
  readonly dropped: ReadonlyArray<CapabilityName>
}

export const fit = (settings: Settings, takes: ReadonlyArray<CapabilityName>): Fitted => {
  const taken = new Set<string>(takes)

  return Record.toEntries(capabilities).reduce<Fitted>(
    ({ dropped, sent }, [name, { needs, without }]: readonly [string, Capability]) =>
      taken.has(name) || !needs(sent)
        ? { sent, dropped }
        : { sent: without(sent), dropped: [...dropped, CapabilityName.make(name)] },
    { sent: settings, dropped: [] }
  )
}

export const without = (settings: Settings, dropped: ReadonlyArray<CapabilityName>): Settings => {
  const omitted = new Set<string>(dropped)

  return Record.toEntries(capabilities).reduce<Settings>(
    (sent, [name, { without: drop }]: readonly [string, Capability]) => omitted.has(name) ? drop(sent) : sent,
    settings
  )
}

export const chatKeysFor = (dropped: ReadonlyArray<CapabilityName>): ReadonlyArray<string> => {
  const omitted = new Set<string>(dropped)

  return Arr.dedupe(
    Record.toEntries(capabilities).flatMap(([name, { chatKeys }]: readonly [string, Capability]) =>
      omitted.has(name) ? chatKeys : []
    )
  )
}
