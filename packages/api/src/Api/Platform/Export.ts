import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import { RunId } from "../../Ids.ts"
import * as Run from "../../Scoring/Run.ts"
import * as Trials from "../../Scoring/Trials.ts"
import { Connection } from "../Database.ts"
import { InOrg } from "./Params.ts"

export const EXPORT_EPISODES_HEADER = "measured-episodes"

export const EXPORT_NEXT_HEADER = "measured-next"

export class Export extends HttpApiGroup.make("export")
  .add(
    HttpApiEndpoint.get("run", "/runs/:run/export", {
      params: { ...InOrg.fields, run: RunId },
      query: {
        cursor: Schema.optional(Trials.Id),
        limit: Schema.optional(Run.EpisodesLimit)
      },
      success: HttpApiSchema.WithHeaders(HttpApiSchema.StreamUint8Array({ contentType: "application/x-ndjson" }), {
        [EXPORT_EPISODES_HEADER]: Schema.optional(Schema.Int),
        [EXPORT_NEXT_HEADER]: Schema.optional(Trials.Id)
      }),
      error: Run.NotFound
    }).annotateMerge(OpenApi.annotations({
      summary: "Export a score run in verifiers' episode format",
      description: "Verifiers' episode JSONL (`traces.jsonl`): one `Episode` per trial result, each a line of JSON, " +
        "streamed as it is read. `vf-replay`, `vf-gepa`, and `prime-rl` read it as it is. The run's `replies` and " +
        "`trajectory` scores are recorded as metrics on every trace of the episode, so each trace's `reward` is that " +
        "reply's score alone. Each trace's `agent.name` is the subject whose reply it holds: `production`, a model's " +
        "id, or `<model>@<prompt id>` for a model asked under a prompt. Its `info.judge_calls` are the judge calls " +
        "that scored it, each image a call was sent recorded in place by digest, not as the image: its URL is " +
        "`omitted:` followed by the digest of the image's URL in the trace.\n\n" +
        "With `limit` or `cursor`, it answers one page: the results after `cursor` (from the first without one), " +
        `\`limit\` of them at most (${Run.EPISODES_PAGE} without one, and never more than ${Run.EPISODES_PAGE_MAX}), ` +
        "usually fewer when their traces are long. `cursor` is a page's `" + EXPORT_NEXT_HEADER + "`: results are " +
        "ordered by id, and any other id answers the results after it, not an error. Its headers say how many lines its body holds " +
        `(\`${EXPORT_EPISODES_HEADER}\`) and the cursor of the page after it (\`${EXPORT_NEXT_HEADER}\`, absent on ` +
        "the last); a body that ends with fewer lines was cut short. The same cursor answers the same results again, " +
        "and a trial of a running run that finished since adds its line. The pages from the first to the last, in " +
        "order, are the whole export. Without either, the whole export is one response, which may end early on a " +
        "large run, with no sign of it: read a large run by page."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org")
  .annotateMerge(OpenApi.annotations({
    title: "Export",
    description: "Score runs in verifiers' format"
  }))
{}
