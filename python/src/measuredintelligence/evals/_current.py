from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar

_headers: ContextVar[Mapping[str, str] | None] = ContextVar("ambral_scenario_headers", default=None)


@contextmanager
def entered(headers: Mapping[str, str]) -> Iterator[None]:
    token = _headers.set(headers)
    try:
        yield
    finally:
        _headers.reset(token)


def headers() -> Mapping[str, str] | None:
    return _headers.get()
