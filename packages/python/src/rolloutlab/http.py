"""The small HTTP interface the clients use, so tests and offline demos can swap it out.

A transport is any callable that takes an :class:`HttpRequest` and returns an :class:`HttpResponse`
(or, for :class:`~rolloutlab.AsyncRolloutlabClient`, an awaitable of one). The default uses the
standard library, so the SDK has no dependencies.
"""

from __future__ import annotations

import asyncio
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Awaitable, Callable, Dict, Optional


@dataclass
class HttpRequest:
    method: str
    url: str
    headers: Dict[str, str] = field(default_factory=dict)
    body: Optional[bytes] = None
    timeout: float = 10.0


@dataclass
class HttpResponse:
    status: int
    #: Header names are lower case.
    headers: Dict[str, str] = field(default_factory=dict)
    body: bytes = b""

    @property
    def ok(self) -> bool:
        return 200 <= self.status <= 299


Transport = Callable[[HttpRequest], HttpResponse]
AsyncTransport = Callable[[HttpRequest], Awaitable[HttpResponse]]


def urllib_transport(req: HttpRequest) -> HttpResponse:
    """Sends a request with ``urllib``. Non-2xx statuses (including 304) are returned, not raised."""
    r = urllib.request.Request(req.url, data=req.body, headers=req.headers, method=req.method)
    try:
        with urllib.request.urlopen(r, timeout=req.timeout) as res:  # noqa: S310 (URL comes from config)
            return HttpResponse(res.status, {k.lower(): v for k, v in res.headers.items()}, res.read())
    except urllib.error.HTTPError as e:
        try:
            body = e.read()
        finally:
            e.close()
        return HttpResponse(e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, body)


async def async_urllib_transport(req: HttpRequest) -> HttpResponse:
    """:func:`urllib_transport` on a worker thread, so it never blocks the event loop."""
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, urllib_transport, req)
