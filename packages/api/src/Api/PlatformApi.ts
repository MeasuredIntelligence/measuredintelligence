import type { Array as Arr } from "effect"
import { HttpApi, type HttpApiGroup, OpenApi } from "effect/http-api"
import { CaptureGroup } from "./Platform/Capture.ts"
import { Datasets } from "./Platform/Datasets.ts"
import { Errors } from "./Platform/Errors.ts"
import { Export } from "./Platform/Export.ts"
import { Keys } from "./Platform/Keys.ts"
import { Models } from "./Platform/Models.ts"
import { Orgs } from "./Platform/Orgs.ts"
import { Prompts } from "./Platform/Prompts.ts"
import { Runs } from "./Platform/Runs.ts"
import { Tasksets } from "./Platform/Tasksets.ts"
import { Traces } from "./Platform/Traces.ts"
import { Workloads } from "./Platform/Workloads.ts"

export { EXPORT_EPISODES_HEADER, EXPORT_NEXT_HEADER } from "./Platform/Export.ts"

export { InOrg } from "./Platform/Params.ts"

const everyStage = { "cache-control": "no-store", "x-content-type-options": "nosniff" }

export const responseHeaders = (deployed: boolean): Record<string, string> =>
  deployed ? { ...everyStage, "strict-transport-security": "max-age=31536000" } : everyStage

export const platform = <const Groups extends Arr.NonEmptyReadonlyArray<HttpApiGroup.Constraint>>(...groups: Groups) =>
  HttpApi.make("ambral-platform")
    .add(...groups)
    .annotateMerge(OpenApi.annotations({ title: "Measured Intelligence Platform API" }))
    .annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" })

export class CliApi extends /* @__PURE__ */ platform(
  Orgs,
  Workloads,
  Traces,
  Errors,
  Models,
  Tasksets,
  Datasets,
  Prompts,
  Runs,
  Export,
  Keys,
  CaptureGroup
) {}
