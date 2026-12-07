"""Shared upstream relay helpers for /api/media, /api/pmedia and /api/hls.

One place for: following redirects by hand (the shared client doesn't), never leaking a pooled connection when a
viewer cancels a range (every seek), and copying only the headers a player needs.
"""

from __future__ import annotations

import asyncio

import httpx
from fastapi.responses import StreamingResponse

from .http import client

_REDIRECTS = (301, 302, 303, 307, 308)
_PASS = {"content-length", "content-range", "accept-ranges", "etag", "last-modified"}


def range_headers(request) -> dict[str, str]:
    """Range plus If-Range, so a resumed read can't stitch two versions of a file together."""
    return {k: request.headers[k.lower()] for k in ("Range", "If-Range") if k.lower() in request.headers}


async def open_upstream(method: str, url: str, headers: dict, timeout: httpx.Timeout, hops: int = 4) -> httpx.Response:
    """Send a streamed request, following up to `hops` redirects. Raises httpx.HTTPError on network failure."""
    c = client()
    up = await c.send(c.build_request(method, url, headers=headers, timeout=timeout), stream=True)
    for _ in range(hops):
        if up.status_code not in _REDIRECTS or not up.next_request:
            break
        nxt = up.next_request
        await up.aclose()
        up = await c.send(c.build_request(nxt.method, nxt.url, headers=headers, timeout=timeout), stream=True)
    return up


def passthrough_headers(up: httpx.Response) -> dict[str, str]:
    # Canonical lowercase keys: Starlette lowercases on output, so mixed case here would emit duplicates.
    out = {k.lower(): v for k, v in up.headers.items() if k.lower() in _PASS}
    # Only advertise seeking when upstream really serves ranges (206, or said so): otherwise a seek returns a full
    # 200 body from byte 0 and players stall.
    if up.status_code == 206:
        out.setdefault("accept-ranges", "bytes")
    out["cache-control"] = "private, max-age=3600"
    return out


def media_type(up: httpx.Response, filename: str | None = None) -> str:
    """Prefer the type implied by the file name (same as direct play) over a CDN's generic octet-stream."""
    ctype = up.headers.get("content-type", "")
    if filename and (not ctype or ctype.startswith(("application/octet-stream", "binary/"))):
        from .playback import _mime  # local import: playback imports routes indirectly

        return _mime(filename)
    return ctype or "application/octet-stream"


class RelayResponse(StreamingResponse):
    """Streams an upstream response and always hands its pooled connection back.

    Viewers cancel ranges all the time (on every seek). A close in the body generator's `finally` never runs when
    the viewer leaves before the first byte (the generator never started), and the cancellation can cut it off
    mid-stream. The close here runs on every exit and is shielded so the cancellation can't interrupt it.
    """

    def __init__(self, up: httpx.Response, chunk: int = 1 << 20, **kw):
        self._up = up
        super().__init__(up.aiter_raw(chunk), **kw)  # 1 MB: 64 KB chunks kept the API CPU-bound on big 4K files

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            await asyncio.shield(self._up.aclose())
