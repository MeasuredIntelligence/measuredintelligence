import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { Authorization, Membership, SignedIn } from "../../Auth/Auth.ts"
import { PromptId } from "../../Ids.ts"
import * as Originals from "../../Scoring/Originals.ts"
import * as Prompt from "../../Scoring/Prompt.ts"
import { Connection } from "../Database.ts"
import { InOrg } from "./Params.ts"

export class Prompts extends HttpApiGroup.make("prompts")
  .add(
    HttpApiEndpoint.post("put", "/", {
      params: InOrg.fields,
      payload: Prompt.PutInput,
      success: Prompt.Put,
      error: [Prompt.TooLong, Prompt.Conflict]
    }).annotateMerge(OpenApi.annotations({
      summary: "Put a prompt",
      description: "Answers its id, `pr_` and the first 16 hex digits of the `message_hash` of a system message " +
        "holding the text exactly, whitespace included. Putting the same text again gives the same id and changes " +
        "nothing. `PromptTooLong` when the text is longer than a prompt may be, naming its length and the most a " +
        "prompt holds (`ceiling`); `PromptConflict` when the org holds another text under that id."
    })),
    HttpApiEndpoint.get("get", "/:prompt", {
      params: { ...InOrg.fields, prompt: PromptId },
      success: Prompt.Prompt,
      error: [Prompt.NotFound, Originals.NotText]
    }).annotateMerge(OpenApi.annotations({
      summary: "Read a prompt",
      description: "Its text, exactly: one the org put, or else an original prompt one of its tasksets' traces opens " +
        "with. `PromptNotText` when that original has no one text a prompt can hold: its message is content parts " +
        "(`parts`), or its text is longer than a prompt may be or holds a character a prompt can't (`invalid`)."
    }))
  )
  .middleware(Authorization)
  .middleware(Membership)
  .middleware(Connection)
  .middleware(SignedIn)
  .prefix("/api/orgs/:org/prompts")
  .annotateMerge(OpenApi.annotations({
    title: "Prompts",
    description: "System prompts to score models under, each by its `pr_…` id, derived from its text"
  }))
{}
