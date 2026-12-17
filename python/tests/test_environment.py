from __future__ import annotations

import json
from typing import Any

import pytest

from conftest import ROOT
from measuredintelligence.evals import environment

CASES: list[dict[str, Any]] = json.loads((ROOT / "packages/sdk/test/fixtures/environment.json").read_text())


@pytest.mark.parametrize("case", CASES, ids=[case["case"] for case in CASES])
def test_chooses_as_the_typescript_sdk_does(case: dict[str, Any]) -> None:
    given = case.get("given", {})
    chosen = environment.choose(case["variables"], **given)
    expected = case["chosen"]
    assert chosen == environment.Chosen(model=expected.get("model"), key=expected.get("key"), source=expected["source"])


def test_takes_the_key_and_address_from_the_environment_and_none_without_a_key() -> None:
    assert environment.endpoint({"MEASURED_API_KEY": "dummy-key"}) == environment.Endpoint(
        api_key="dummy-key", url="https://measured.dev"
    )
    assert environment.endpoint(
        {"AMBRAL_API_KEY": "dummy-legacy-key", "AMBRAL_URL": "http://legacy.test"}
    ) == environment.Endpoint(api_key="dummy-legacy-key", url="http://legacy.test")
    assert environment.endpoint(
        {
            "MEASURED_API_KEY": "dummy-key",
            "AMBRAL_API_KEY": "dummy-legacy-key",
            "MEASURED_URL": "http://measured.test",
            "AMBRAL_URL": "http://legacy.test",
        }
    ) == environment.Endpoint(api_key="dummy-key", url="http://measured.test")
    assert environment.endpoint(
        {"MEASURED_API_KEY": "dummy-key", "MEASURED_URL": "http://dummy.test"}, url="http://code.test"
    ) == environment.Endpoint(api_key="dummy-key", url="http://code.test")
    assert environment.endpoint({"MEASURED_API_KEY": ""}) is None
    assert environment.endpoint({"MEASURED_API_KEY": "dummy-key"}, api_key="") is None
