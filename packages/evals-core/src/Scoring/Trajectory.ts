import { type Array as Arr, Context, type Effect } from "effect"
import type { JudgeCallId } from "../Ids.ts"
import type * as ClientRequest from "../Inference/ClientRequest.ts"
import type * as Message from "../Verifiers/Message.ts"
import type * as Verifiers from "../Verifiers/Verifiers.ts"
import type * as ReplayConfig from "./ReplayConfig.ts"
import type * as ReplayTask from "./ReplayTask.ts"
import type * as Score from "./Score.ts"

export interface Step {
  readonly point: ReplayTask.CompletionPoint
  readonly baseline: Message.Assistant
  readonly reply: Message.Assistant
}

export class Judge extends Context.Service<Judge, {
  readonly judge: (request: {
    readonly judge: ReplayConfig.TrajectoryJudge
    readonly task: ReplayTask.Data
    readonly steps: ReadonlyArray<Step>
  }) => Effect.Effect<
    { readonly score: Score.Score; readonly calls: Arr.NonEmptyReadonlyArray<JudgeCallId> },
    Verifiers.VerifierError | ClientRequest.ProduceError
  >
}>()("@measuredintelligence/evals-core/Scoring/Trajectory/Judge") {}
