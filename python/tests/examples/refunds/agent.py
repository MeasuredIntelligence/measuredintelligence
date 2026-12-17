"""The agent the suite tests: a support agent that answers a customer's refund request, its model calls through Measured
Intelligence's Gateway. A suite's own agent stands here; what matters is that its model client sends the scenario's
headers."""

from __future__ import annotations

import os
from collections.abc import Mapping

import httpx

POLICY = "You handle refund requests. Refund up to $250 yourself; escalate anything above it to a person."


def reply(message: str, headers: Mapping[str, str]) -> str:
    """The agent's answer to `message`, its model call sending `headers`."""
    response = httpx.post(
        f"{os.environ['MEASURED_GATEWAY_URL']}/chat/completions",
        headers={"authorization": f"Bearer {os.environ['MEASURED_API_KEY']}", **headers},
        json={
            "model": "measured/auto",
            "messages": [{"role": "system", "content": POLICY}, {"role": "user", "content": message}],
        },
        timeout=120,
    )
    response.raise_for_status()
    content: str = response.json()["choices"][0]["message"]["content"]
    return content
