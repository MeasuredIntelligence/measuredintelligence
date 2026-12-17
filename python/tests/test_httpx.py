from __future__ import annotations

import asyncio

import httpx
import pytest

from conftest import ReportApi
from measuredintelligence.evals import ReportError, Scenario, open_run
from measuredintelligence.evals.httpx import AsyncTransport, Transport


def echo(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={name: request.headers.get(name) for name in ("x-measured-eval", "x-session-id")})


def test_refuses_a_call_outside_a_scenario_sending_nothing() -> None:
    sent: list[httpx.Request] = []

    def kept(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return echo(request)

    client = httpx.Client(transport=Transport(httpx.MockTransport(kept)))

    with pytest.raises(ReportError, match="outside a scenario"):
        client.get("https://gateway.dummy.test/v1/models")
    assert sent == []


def test_adds_the_current_scenarios_headers_within_its_block_and_none_after(report_api: ReportApi) -> None:
    client = httpx.Client(transport=Transport(httpx.MockTransport(echo)))
    with open_run("support-agent", "refunds") as run:
        scenario = run.scenario("refunds/a", session="session-a-0001")
        with scenario.current():
            answered = client.post("https://gateway.dummy.test/v1/chat/completions", headers={"x-session-id": "x"})
        with pytest.raises(ReportError):
            client.get("https://gateway.dummy.test/v1/models")
        scenario.send({"rewards": {}})

    assert answered.json() == dict(scenario.headers)


def test_gives_each_of_two_asyncio_tasks_its_own_scenario(report_api: ReportApi) -> None:
    client = httpx.AsyncClient(transport=AsyncTransport(httpx.MockTransport(echo)))

    async def call(scenario: Scenario) -> dict[str, str]:
        with scenario.current():
            await asyncio.sleep(0.01)
            answered = await client.post("https://gateway.dummy.test/v1/chat/completions")
        return dict(answered.json())

    async def both(first: Scenario, second: Scenario) -> list[dict[str, str]]:
        return list(await asyncio.gather(call(first), call(second)))

    with open_run("support-agent", "refunds") as run:
        first = run.scenario("refunds/a", session="session-a-0001")
        second = run.scenario("refunds/b", session="session-b-0001")
        answers = asyncio.run(both(first, second))
        first.send({"rewards": {}})
        second.send({"rewards": {}})

    assert answers == [dict(first.headers), dict(second.headers)]
