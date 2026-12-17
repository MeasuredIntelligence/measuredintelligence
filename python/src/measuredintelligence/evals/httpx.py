"""httpx transports that add the current scenario's headers to each request, for a model client built once, at module
scope, rather than once per scenario:

```python
import httpx
from openai import OpenAI
from measuredintelligence.evals.httpx import Transport

client = OpenAI(base_url=gateway_url, http_client=httpx.Client(transport=Transport()))

with scenario.current():
    agent(client, "Refund invoice inv_123")
```

The current scenario is the one whose `current()` block the call is made within, in the same thread or asyncio task, or
one started within it. A request made outside any is refused, rather than sent without them: the Gateway would record it
as production."""

from __future__ import annotations

import httpx

from . import _current
from .errors import ReportError

OUTSIDE = (
    "A model call through measuredintelligence.evals' transport was made outside a scenario: make it within "
    "`with scenario.current():`, so it carries the scenario's headers."
)


def _with_headers(request: httpx.Request) -> httpx.Request:
    headers = _current.headers()
    if headers is None:
        raise ReportError(OUTSIDE)
    request.headers.update(headers)
    return request


class Transport(httpx.BaseTransport):
    """Sends each request through `wrapped` (httpx's own by default) with the current scenario's headers."""

    def __init__(self, wrapped: httpx.BaseTransport | None = None) -> None:
        self._wrapped = wrapped if wrapped is not None else httpx.HTTPTransport()

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        return self._wrapped.handle_request(_with_headers(request))

    def close(self) -> None:
        self._wrapped.close()


class AsyncTransport(httpx.AsyncBaseTransport):
    """`Transport`, for `httpx.AsyncClient` (an `AsyncOpenAI`'s `http_client`)."""

    def __init__(self, wrapped: httpx.AsyncBaseTransport | None = None) -> None:
        self._wrapped = wrapped if wrapped is not None else httpx.AsyncHTTPTransport()

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        return await self._wrapped.handle_async_request(_with_headers(request))

    async def aclose(self) -> None:
        await self._wrapped.aclose()
