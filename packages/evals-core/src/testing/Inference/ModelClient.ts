import { Context, Effect, Layer, Ref } from "effect"
import type * as ClientRequest from "../../Inference/ClientRequest.ts"
import * as ModelClient from "../../Inference/ModelClient.ts"

export class Recorded extends Context.Service<Recorded, {
  readonly requests: Effect.Effect<ReadonlyArray<ModelClient.Request>>
}>()("@measuredintelligence/evals-core/testing/Inference/ModelClient/Recorded") {}

export const layerScripted = (
  answers: ReadonlyArray<Effect.Effect<ClientRequest.Completion, ClientRequest.ProduceError>>
): Layer.Layer<ModelClient.ModelClient | Recorded> =>
  Layer.effectContext(
    Effect.gen(function*() {
      const queue = yield* Ref.make([...answers])
      const requests = yield* Ref.make<ReadonlyArray<ModelClient.Request>>([])

      return Context.make(Recorded, Recorded.of({ requests: Ref.get(requests) })).pipe(
        Context.add(
          ModelClient.ModelClient,
          ModelClient.ModelClient.of({
            produce: Effect.fn("TestModelClient.produce")(function*(request) {
              yield* Ref.update(requests, (all) => [...all, request])

              const next = yield* Ref.modify(queue, ([head, ...rest]) => [head, rest] as const)

              if (next === undefined) {
                return yield* Effect.die(new Error(`TestModelClient: no scripted answer left for ${request.model}`))
              }

              return yield* next
            })
          })
        )
      )
    })
  )
