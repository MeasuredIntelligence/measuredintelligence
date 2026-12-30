import { type ModelCall, Time, type Tool, Wire } from "@measuredintelligence/evals-core/schemas"
import { Effect, Option, Predicate, Result, Schema } from "effect"
import { ExternalSpanId } from "../Ids.ts"
import type { Session } from "../IngestCall.ts"
import type { RowExtractor } from "../internal/adapter.ts"
import * as Normalize from "../internal/ingestNormalize.ts"
import {
  costFromLangfuseDetails,
  LangfuseCostDetails,
  LangfuseUsageDetails,
  usageFromLangfuseDetails
} from "../internal/langfuse.ts"

const TrimmedExternalSpanId = Schema.Trim.pipe(Schema.decodeTo(ExternalSpanId))

const ToolDefinitionMapEntry = Schema.Union([
  Normalize.jsonOrJsonString(Schema.JsonObject),
  Schema.String
]).pipe(
  Schema.NullOr,
  Schema.catchDecoding(() => Effect.succeedSome(null))
)

const ToolDefinitions = Normalize.jsonOrJsonString(
  Schema.Union([
    Schema.Array(Schema.Json),
    Schema.Record(Schema.String, ToolDefinitionMapEntry)
  ])
)

const Row = Schema.Struct({
  id: Normalize.soft(TrimmedExternalSpanId),
  trace_id: Normalize.soft(Normalize.TrimmedNonEmpty),
  type: Normalize.soft(Normalize.TrimmedNonEmpty),
  input: Normalize.soft(Normalize.ParquetJson),
  output: Normalize.soft(Normalize.ParquetJson),
  provided_model_name: Normalize.soft(Normalize.TrimmedModelName),
  model: Normalize.soft(Normalize.TrimmedModelName),
  model_parameters: Normalize.soft(Normalize.jsonOrJsonString(Normalize.SamplingInput)),
  usage_details: Normalize.soft(Normalize.jsonOrJsonString(LangfuseUsageDetails)),
  cost_details: Normalize.soft(Normalize.jsonOrJsonString(LangfuseCostDetails)),
  start_time: Normalize.soft(Normalize.FlexTimestamp),
  end_time: Normalize.soft(Normalize.FlexTimestamp),
  completion_start_time: Normalize.soft(Normalize.FlexTimestamp),
  session_id: Normalize.soft(Normalize.TrimmedSessionId),
  user_id: Normalize.soft(Normalize.TrimmedEndUserId),
  tool_definitions: Normalize.soft(ToolDefinitions),
  tags: Normalize.soft(Normalize.StringArrayCoerced),
  level: Normalize.soft(Normalize.TrimmedNonEmpty),
  status_message: Normalize.soft(Schema.String)
}).annotate({ identifier: "LangfuseExportRow" })

const decodeRow = Schema.decodeUnknownOption(Row)

const withMapName = (name: string, obj: Schema.JsonObject): Schema.JsonObject =>
  Predicate.isString(obj["name"]) && obj["name"].trim() !== "" ? obj : { ...obj, name }

const toolsFromDefinitions = (
  defs: typeof ToolDefinitions.Type
): ReadonlyArray<Tool.Tool> => {
  if (Array.isArray(defs)) return Normalize.normalizeTools(defs)

  return Object.entries(defs).flatMap(([name, entry]) => {
    if (Predicate.isString(entry)) {
      return Option.toArray(Normalize.normalizeTool({ name, description: entry }))
    }

    if (Wire.isJsonObject(entry)) {
      return Option.toArray(Normalize.normalizeTool(withMapName(name, entry)))
    }

    return []
  })
}

const emptyInput: Normalize.ParsedVendorInput = { messages: [], tools: [], toolsCaptured: false }

export const extractRow: RowExtractor = (raw) => {
  const decoded = decodeRow(raw)

  if (Option.isNone(decoded)) return Result.fail("malformed_messages")

  const row = decoded.value

  if (row.type === undefined || row.type.toUpperCase() !== "GENERATION") return Result.fail("not_llm_span")

  const externalSpanId = Option.fromUndefinedOr(row.id)

  if (Option.isNone(externalSpanId)) return Result.fail("not_llm_span")

  const session = Option.map(
    Option.fromUndefinedOr(row.session_id),
    (id): Session => ({ id, via: "langfuse.session_id" })
  )

  const traceKey = Normalize.normalizeTraceKey(row.session_id ?? row.trace_id ?? externalSpanId.value)

  const inputResult = row.input !== undefined
    ? Normalize.parseVendorInput(row.input)
    : Result.succeed(emptyInput)

  if (Result.isFailure(inputResult)) return Result.fail(inputResult.failure)

  const { finishReason: rawFinishReason, reply } = row.output !== undefined
    ? Normalize.parseVendorOutput(row.output)
    : { finishReason: Option.none(), reply: Option.none() }

  if (inputResult.success.messages.length === 0 && Option.isNone(reply)) {
    return Result.fail("missing_content")
  }

  const definitionTools = row.tool_definitions !== undefined ? toolsFromDefinitions(row.tool_definitions) : []
  const tools = definitionTools.length > 0 ? definitionTools : inputResult.success.tools

  const hasToolDefinitions = row.tool_definitions !== undefined &&
    (Array.isArray(row.tool_definitions) || Object.keys(row.tool_definitions).length > 0)

  const toolsCaptured = inputResult.success.toolsCaptured || hasToolDefinitions
  const isError = row.level !== undefined && row.level.toUpperCase() === "ERROR"

  const error: Option.Option<ModelCall.Error> = isError
    ? Option.some({ type: "error", message: row.status_message ?? "" })
    : Option.none()

  const finishReason = Normalize.normalizeFinishReason(rawFinishReason, reply, Option.isSome(error))
  const model = Option.fromUndefinedOr(row.provided_model_name ?? row.model)
  const sampling = Option.flatMap(Option.fromUndefinedOr(row.model_parameters), Normalize.samplingFromInput)
  const cost = Option.flatMap(Option.fromUndefinedOr(row.cost_details), costFromLangfuseDetails)

  const usage = Option.flatMap(
    Option.fromUndefinedOr(row.usage_details),
    (details) => usageFromLangfuseDetails(details, cost)
  )

  const startMs = Option.fromUndefinedOr(row.start_time)
  const endMs = Option.fromUndefinedOr(row.end_time)
  const completionStartMs = Option.fromUndefinedOr(row.completion_start_time)
  const timeSpan = Normalize.timeSpanFromEpochMillis(startMs, endMs)
  const at = Option.getOrElse(startMs, () => Time.EpochMillis.make(0))
  const firstTokenMs = Normalize.firstTokenMsFromInstants(startMs, completionStartMs)
  const endUser = Option.fromUndefinedOr(row.user_id)
  const labels = Normalize.mergeLabels({}, Normalize.tagEntries(row.tags ?? []))

  return Result.succeed(Normalize.buildExtractedCall({
    externalSpanId: externalSpanId.value,
    traceKey,
    messages: inputResult.success.messages,
    reply,
    tools,
    toolsCaptured,
    model,
    sampling,
    finishReason,
    usage,
    time: timeSpan,
    error,
    firstTokenMs,
    at,
    session,
    endUser,
    labels
  }))
}
