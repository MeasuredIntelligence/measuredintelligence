export const sessionViaAttrKeys = {
  "gen_ai.conversation.id": ["gen_ai.conversation.id"],
  "langfuse.session_id": ["langfuse.session.id"],
  session_id: [
    "session.id",
    "langsmith.trace.session_id",
    "traceloop.association.properties.session_id",
    "ai.telemetry.metadata.sessionId",
    "ai.telemetry.metadata.session_id",
    "braintrust.metadata.session_id"
  ]
} satisfies Record<string, ReadonlyArray<string>>

export const END_USER_ATTR_KEYS: ReadonlyArray<string> = [
  "enduser.id",
  "user.id",
  "langfuse.user.id",
  "traceloop.association.properties.user_id",
  "langsmith.metadata.user_id",
  "ai.telemetry.metadata.userId",
  "ai.telemetry.metadata.user_id",
  "braintrust.metadata.user_id"
]
