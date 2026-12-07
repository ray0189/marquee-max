"""The /api/media relay must hand every upstream connection back, however the viewer leaves.

Regression: viewers cancel ranges constantly (every seek, every parallel range the player drops). The relay
leaked the pooled TorBox connection when a viewer left before the first byte or mid-stream; after ~100 leaks
the pool was empty and every request failed with PoolTimeout -> 500 (seen on the test instance).

Real servers on both sides (uvicorn), so disconnects are real TCP disconnects, not test-transport shortcuts.
"""

import asyncio
import socket

import httpx
import pytest
import uvicorn

from app import http, rds, security
from app.db import init_db
from app.main import app
from tests.test_auth import join, make_link

SIZE = 64 << 20  # 64 MB "film"
POOL = 8  # deliberately small: a single leak per 8 cancellations would exhaust it within the test


def _port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


async def upstream(scope, receive, send):
    """A slow CDN: answers Range requests with 206, 64 KB at a time."""
    if scope["type"] != "http":
        return
    rng = dict(scope["headers"]).get(b"range", b"bytes=0-").decode()
    start, _, end = rng.removeprefix("bytes=").partition("-")
    start, end = int(start), int(end or SIZE - 1)
    await send({"type": "http.response.start", "status": 206, "headers": [
        (b"content-range", f"bytes {start}-{end}/{SIZE}".encode()), (b"content-length", str(end - start + 1).encode()),
        (b"accept-ranges", b"bytes"), (b"content-type", b"video/x-matroska")]})
    left = end - start + 1
    while left > 0:
        n = min(left, 64 << 10)
        await send({"type": "http.response.body", "body": b"\0" * n, "more_body": left > n})
        left -= n
        await asyncio.sleep(0.002)


async def _serve(asgi, port):
    server = uvicorn.Server(uvicorn.Config(asgi, host="127.0.0.1", port=port, log_level="warning", lifespan="off"))
    task = asyncio.create_task(server.serve())
    for _ in range(200):
        if server.started:
            break
        await asyncio.sleep(0.02)
    return server, task


@pytest.fixture(scope="module", autouse=True)
async def _db():
    await init_db()


@pytest.mark.usefixtures("relay_on")
async def test_200_cancelled_ranges_leave_the_pool_healthy():
    await rds.redis.flushall()
    up_port, app_port = _port(), _port()
    up_srv, up_task = await _serve(upstream, up_port)
    app_srv, app_task = await _serve(app, app_port)
    old = http._client
    http._client = httpx.AsyncClient(limits=httpx.Limits(max_connections=POOL, max_keepalive_connections=POOL),
                                     timeout=httpx.Timeout(10.0, pool=2.0), follow_redirects=False)
    try:
        lid, tok = await make_link("pool")
        base = f"http://127.0.0.1:{app_port}"
        async with httpx.AsyncClient(base_url=base, timeout=10) as c:
            session = (await join(c, tok)).json()["session"]
        did = security.read_session_full(session).device_id
        sig = security.sign_media(7, 8, lid, did)
        await rds.redis.set("dlraw:7:8", f"http://127.0.0.1:{up_port}/film.mkv")

        async def cancelled(i: int):
            # A fresh client per range = a fresh TCP connection the viewer then drops, like the browser aborting.
            async with httpx.AsyncClient(base_url=base, timeout=10) as v:
                start = (i * 1_048_576) % (SIZE - 4_194_304)
                async with v.stream("GET", f"/api/media/{sig}", headers={"Range": f"bytes={start}-{start + 4_194_303}"}) as r:
                    assert r.status_code == 206, r.status_code
                    if i % 3:  # two in three leave mid-stream, one in three right after the headers
                        async for _ in r.aiter_raw(65536):
                            break

        for batch in range(0, 240, 12):  # 240 cancellations, 12 at a time (parallel ranges + seeks)
            await asyncio.gather(*(cancelled(i) for i in range(batch, batch + 12)))

        # Every upstream connection is back: none busy once the dust settles.
        for _ in range(100):
            stats = http.pool_stats()
            if stats.get("busy", 1) == 0:
                break
            await asyncio.sleep(0.05)
        assert stats["busy"] == 0, stats
        assert stats["connections"] <= POOL

        # And the relay still serves: a full range, start to finish, with the right bytes count.
        async with httpx.AsyncClient(base_url=base, timeout=10) as v:
            r = await v.get(f"/api/media/{sig}", headers={"Range": "bytes=0-1048575"})
        assert r.status_code == 206 and len(r.content) == 1_048_576
        assert r.headers["content-range"] == f"bytes 0-1048575/{SIZE}"

        # Health reports the pool (counts only).
        async with httpx.AsyncClient(base_url=base, timeout=10) as v:
            h = (await v.get("/api/health")).json()["upstream_pool"]
        assert set(h) >= {"connections", "busy", "idle", "limit"} and h["limit"] == POOL
    finally:
        await http._client.aclose()
        http._client = old
        app_srv.should_exit = True
        up_srv.should_exit = True
        await asyncio.gather(app_task, up_task, return_exceptions=True)


@pytest.mark.usefixtures("relay_on")
async def test_upstream_failure_is_a_clean_502_not_500():
    await rds.redis.flushall()
    lid, tok = await make_link("p502")
    port = _port()  # nothing listens here
    srv, task = await _serve(app, _port())
    try:
        base = f"http://127.0.0.1:{srv.config.port}"
        async with httpx.AsyncClient(base_url=base, timeout=10) as c:
            session = (await join(c, tok)).json()["session"]
            did = security.read_session_full(session).device_id
            sig = security.sign_media(9, 9, lid, did)
            await rds.redis.set("dlraw:9:9", f"http://127.0.0.1:{port}/gone.mkv?token=SECRETKEY123")
            r = await c.get(f"/api/media/{sig}", headers={"Range": "bytes=0-99"})
        assert r.status_code == 502 and "SECRETKEY123" not in r.text
        assert await rds.redis.get("dlraw:9:9") is None  # bad link dropped: the next request fetches a fresh one
    finally:
        srv.should_exit = True
        await asyncio.gather(task, return_exceptions=True)
