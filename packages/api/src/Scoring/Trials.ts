import {
  Array as Arr,
  Effect,
  Match,
  Option,
  Predicate,
  Schema,
  SchemaGetter,
  SchemaIssue,
  SchemaTransformation
} from "effect"
import { Hex128, ModelId, PROMPT_ID_PATTERN, PromptId, RepeatIndex, ScenarioId } from "../Ids.ts"
import type * as Model from "../Model/Model.ts"

const PRODUCTION: typeof Model.ReservedId.Type = "production"

const Production = Schema.TaggedStruct("production", {}).annotate({ identifier: "RunProduction" })

const Candidate = Schema.TaggedStruct("candidate", { model: ModelId, prompt: Schema.optional(PromptId) }).annotate({
  identifier: "RunCandidate"
})

const Prompted = Schema.Struct({ model: ModelId, prompt: PromptId }).annotate({ identifier: "RunPromptedSubject" })

const Plain = Schema.Union([Schema.Literal(PRODUCTION), ModelId])

const plainOf = (subject: typeof Plain.Type): typeof Production.Encoded | typeof Candidate.Encoded =>
  subject === PRODUCTION ? Production.make({}) : Candidate.make({ model: subject })

export const Subject = Schema.Union([Plain, Prompted]).pipe(
  Schema.decodeTo(
    Schema.Union([Production, Candidate]),
    SchemaTransformation.transform<
      typeof Production.Encoded | typeof Candidate.Encoded,
      typeof Plain.Type | typeof Prompted.Type
    >({
      decode: (subject) =>
        Predicate.isString(subject)
          ? plainOf(subject)
          : Candidate.make({ model: subject.model, prompt: subject.prompt }),
      encode: (subject) =>
        Match.valueTags(subject, {
          production: () => PRODUCTION,
          candidate: ({ model, prompt }) =>
            prompt === undefined
              ? ModelId.make(model)
              : Prompted.make({ model: ModelId.make(model), prompt: PromptId.make(prompt) })
        })
    })
  )
).annotate({ identifier: "RunSubject" })

export type Subject = typeof Subject.Type

export const Named = Plain.pipe(
  Schema.decodeTo(
    Schema.Union([Production, Candidate]),
    new SchemaTransformation.Transformation(
      SchemaGetter.transform(plainOf),
      SchemaGetter.transformEffect((subject: typeof Production.Encoded | typeof Candidate.Encoded, options) =>
        Match.valueTags(subject, {
          production: () => Effect.succeed(PRODUCTION),
          candidate: ({ model, prompt }) =>
            prompt === undefined
              ? Effect.succeed(ModelId.make(model))
              : Effect.fail(
                new SchemaIssue.InvalidValue(
                  { message: "a candidate asked under a prompt has no name alone" },
                  subject,
                  options
                )
              )
        })
      )
    )
  )
).annotate({ identifier: "RunSubjectName" })

const PROMPTED = new RegExp(`^(.+)@(${PROMPT_ID_PATTERN})$`)

export const StoredSubject = Schema.String.pipe(
  Schema.decodeTo(
    Subject,
    SchemaTransformation.transform<typeof Subject.Encoded, string>({
      decode: (stored) => {
        const prompted = PROMPTED.exec(stored)

        return prompted === null ? stored : { model: prompted[1] ?? "", prompt: prompted[2] ?? "" }
      },
      encode: (subject) => Predicate.isString(subject) ? subject : `${subject.model}@${subject.prompt}`
    })
  )
).annotate({ identifier: "RunStoredSubject" })

export const candidate = (model: ModelId): Subject => Candidate.make({ model })

export const keyOf = Schema.encodeSync(StoredSubject)

export const promptOf = (subject: Subject): Option.Option<PromptId> =>
  Match.valueTags(subject, {
    production: () => Option.none(),
    candidate: ({ prompt }) => Option.fromUndefinedOr(prompt)
  })

export const promptsOf = (subjects: ReadonlyArray<Subject>): Array<PromptId> =>
  Arr.dedupe(subjects.flatMap((subject) => Option.toArray(promptOf(subject))))

export const Id = Hex128.pipe(Schema.brand("TrialResultId")).annotate({ identifier: "TrialResultId" })

export type Id = typeof Id.Type

export const State = Schema.Literals(["queued", "running", "retrying"]).annotate({ identifier: "TrialState" })

export type State = typeof State.Type

export const Health = Schema.Literals(["active", "queued", "retrying", "stalled"]).annotate({ identifier: "RunHealth" })

export type Health = typeof Health.Type

export const Repeat = Schema.Struct({ scenario: ScenarioId, repeat: RepeatIndex }).annotate({
  identifier: "TrialRepeat"
})

export type Repeat = typeof Repeat.Type
