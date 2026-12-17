import { CompletionPointKey, type MessageHash, TaskKey, type ToolsHash } from "../Ids.ts"
import * as Digest from "../internal/digest.ts"

export { TaskKey }

export const of = (tools: ToolsHash, messages: Iterable<MessageHash>): TaskKey => {
  let key = TaskKey.make(Digest.ofFields(["TaskKey", tools]))

  for (const message of messages) key = extend(key, message)

  return key
}

export const extend = (key: TaskKey, message: MessageHash): TaskKey =>
  TaskKey.make(Digest.ofFields(["TaskKey", key, message]))

export const completionPoint = (prompt: TaskKey, reference: MessageHash): CompletionPointKey =>
  CompletionPointKey.make(Digest.ofFields(["CompletionPoint", prompt, reference]))
