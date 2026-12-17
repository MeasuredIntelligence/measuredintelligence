/**
 * The SDK's one error: every call that fails, fails with it, and `openRun`'s promises reject with it. Its message is a
 * sentence of its own, saying what was refused or couldn't be done, and what to do about it.
 */
import { Schema } from "effect"

/** Why a call failed, in a sentence: what was refused or couldn't be done, and what to do about it. */
export class ReportError extends Schema.TaggedError<ReportError>()("AmbralReportError", { message: Schema.String }) {}
