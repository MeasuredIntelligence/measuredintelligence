/**
 * The agent the suite tests: a support agent that answers a customer's refund request, its model calls through
 * Measured Intelligence's Gateway. A suite's own agent stands here; what matters is that its model client sends the
 * scenario's headers.
 */
const POLICY = "You handle refund requests. Refund up to $250 yourself; escalate anything above it to a person."

/** The agent's answer to `message`, its model call sending `headers`. */
export const reply = async (message: string, headers: Readonly<Record<string, string>>): Promise<string> => {
  const response = await fetch(`${process.env["MEASURED_GATEWAY_URL"]}/chat/completions`, {
    method: "POST",
    headers: {
      ...headers,
      authorization: `Bearer ${process.env["MEASURED_API_KEY"]}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: "measured/auto",
      messages: [{ role: "system", content: POLICY }, { role: "user", content: message }]
    })
  })

  if (!response.ok) throw new Error(`The Gateway answered ${response.status}: ${await response.text()}`)

  // What a Chat Completions call answers, as far as the agent reads it.
  const answer: { readonly choices: ReadonlyArray<{ readonly message: { readonly content: string } }> } = JSON.parse(
    await response.text()
  )

  return answer.choices[0]?.message.content ?? ""
}
