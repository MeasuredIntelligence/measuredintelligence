from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

DEFAULT_URL = "https://measured.dev"

MISSING_KEY = "Set MEASURED_API_KEY to the org's API key, the one its agent calls the Gateway with."


@dataclass(frozen=True)
class Chosen:
    model: str | None
    key: str | None
    source: str


@dataclass(frozen=True)
class Endpoint:
    api_key: str = field(repr=False)
    url: str


def _variable(variables: Mapping[str, str], name: str) -> str | None:
    value = variables.get(name)
    return None if value == "" else value


def _setting(variables: Mapping[str, str], suffix: str) -> str | None:
    return _variable(variables, f"MEASURED_{suffix}") or _variable(variables, f"AMBRAL_{suffix}")


def _github(variables: Mapping[str, str]) -> str | None:
    run = _variable(variables, "GITHUB_RUN_ID")
    return None if run is None else f"github/{run}/{_variable(variables, 'GITHUB_RUN_ATTEMPT') or '1'}"


def _prefixed(prefix: str, name: str) -> Callable[[Mapping[str, str]], str | None]:
    def key(variables: Mapping[str, str]) -> str | None:
        value = _variable(variables, name)
        return None if value is None else f"{prefix}/{value}"

    return key


_CI_KEYS: tuple[Callable[[Mapping[str, str]], str | None], ...] = (
    _github,
    _prefixed("gitlab", "CI_PIPELINE_ID"),
    _prefixed("circleci", "CIRCLE_WORKFLOW_ID"),
    _prefixed("buildkite", "BUILDKITE_BUILD_ID"),
)


def _on_ci(variables: Mapping[str, str]) -> bool:
    ci = _variable(variables, "CI")
    return ci is not None and ci.lower() not in ("0", "false")


def choose(
    variables: Mapping[str, str], *, model: str | None = None, key: str | None = None, source: str | None = None
) -> Chosen:
    ci_key = next((found for found in (key_of(variables) for key_of in _CI_KEYS) if found is not None), None)
    return Chosen(
        model=model if model is not None else _setting(variables, "EVAL_MODEL"),
        key=key if key is not None else _setting(variables, "EVAL_KEY") or ci_key,
        source=source
        if source is not None
        else _setting(variables, "EVAL_SOURCE") or ("ci" if _on_ci(variables) else "local"),
    )


def endpoint(variables: Mapping[str, str], *, api_key: str | None = None, url: str | None = None) -> Endpoint | None:
    key = (None if api_key == "" else api_key) if api_key is not None else _setting(variables, "API_KEY")
    if key is None:
        return None
    return Endpoint(api_key=key, url=url if url is not None else _setting(variables, "URL") or DEFAULT_URL)
