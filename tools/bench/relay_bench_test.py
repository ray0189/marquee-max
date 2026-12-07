"""Relay benchmark (not part of the suite): seek storms and sustained throughput through /api/media and /api/pmedia,
against a local synthetic CDN. Run against the old and new trees with the same pool size and the same load."""

import asyncio
import json
import os
import resource
import statistics
import time

import httpx
import pytest

from app import http, rds, security
from app.config import cfg
from app.db import init_db
from app.main import app
from app.providers import media as pmedia
from tests.test_auth import join, make_link
from tests.test_media_relay_pool import SIZE, _port, _serve

POOL = int(os.environ.get("POOL", "16"))
OPEN = {"n": 0, "peak": 0}


async def cdn(scope, receive, send):
    """Fast synthetic CDN: Range-aware, 1 MB writes, counts open responses."""
    if scope["type"] != "http":
        return
    OPEN["n"] += 1
    OPEN["peak"] = max(OPEN["peak"], OPEN["n"])
    try:
        rng = dict(scope["headers"]).get(b"range", b"bytes=0-").decode()
        a, _, b = rng.removeprefix("bytes=").partition("-")
        a, b = int(a), int(b or SIZE - 1)
        await send({"type": "http.response.start", "status": 206, "headers": [
            (b"content-range", f"bytes {a}-{b}/{SIZE}".encode()), (b"content-length", str(b - a + 1).encode()),
            (b"accept-ranges", b"bytes"), (b"content-type", b"application/octet-stream")]})
        chunk = b"\0" * (1 << 20)
        left = b - a + 1
        while left > 0:
            n = min(left, len(chunk))
            await send({"type": "http.response.body", "body": chunk[:n], "more_body": left > n})
            left -= n
    finally:
        OPEN["n"] -= 1


@pytest.fixture(scope="module", autouse=True)
async def _db():
    await init_db()


@pytest.mark.parametrize("route", ["media", "pmedia"])
async def test_bench(route, monkeypatch):
    monkeypatch.setattr(cfg, "torbox_relay_fallback", True)
    await rds.redis.flushall()
    OPEN.update(n=0, peak=0)
    up_port, app_port = _port(), _port()
    _, up_task = await _serve(cdn, up_port)
    app_srv, app_task = await _serve(app, app_port)
    old = http._client
    http._client = httpx.AsyncClient(limits=httpx.Limits(max_connections=POOL, max_keepalive_connections=POOL),
                                     timeout=httpx.Timeout(10.0, pool=3.0), follow_redirects=False)
    out = {"route": route, "tree": os.environ.get("TREE", "?")}
    try:
        lid, tok = await make_link(f"bench-{route}")
        base = f"http://127.0.0.1:{app_port}"
        async with httpx.AsyncClient(base_url=base, timeout=10) as c:
            session = (await join(c, tok)).json()["session"]
        did = security.read_session_full(session).device_id
        url = f"http://127.0.0.1:{up_port}/film.mkv"
        if route == "media":
            path = f"/api/media/{security.sign_media(7, 8, lid, did)}"
            await rds.redis.set("dlraw:7:8", url)
        else:
            path = f"/api/pmedia/{pmedia.sign('torbox', 7, 8, lid, did)}"
            await rds.redis.set("pv:dl:torbox:7:8", url)

        ru0, t0 = resource.getrusage(resource.RUSAGE_SELF), time.perf_counter()
        ttfb, codes = [], {}

        async def seek(i: int):
            async with httpx.AsyncClient(base_url=base, timeout=10) as v:
                start = (i * 3_145_728) % (SIZE - 8_388_608)
                s = time.perf_counter()
                try:
                    async with v.stream("GET", path, headers={"Range": f"bytes={start}-"}) as r:
                        codes[r.status_code] = codes.get(r.status_code, 0) + 1
                        ttfb.append(time.perf_counter() - s)
                        if os.environ.get("CANCEL") != "headers":
                            async for _ in r.aiter_raw(65536):
                                break  # the player seeks again: cancel
                except httpx.HTTPError as e:
                    codes[type(e).__name__] = codes.get(type(e).__name__, 0) + 1

        for batch in range(0, 300, 15):  # 300 cancelled seeks, 15 in parallel
            await asyncio.gather(*(seek(i) for i in range(batch, batch + 15)))
        await asyncio.sleep(1.0)
        out["seek_codes"] = codes
        out["seek_ttfb_ms_p50"] = round(statistics.median(ttfb) * 1000, 1) if ttfb else None
        out["seek_ttfb_ms_p95"] = round(sorted(ttfb)[int(len(ttfb) * 0.95) - 1] * 1000, 1) if ttfb else None
        out["upstream_open_after_storm"] = OPEN["n"]

        # Sustained read of the whole 64 MB file after the storm (is the pool still usable, and how fast?)
        s = time.perf_counter()
        n = 0
        try:
            async with httpx.AsyncClient(base_url=base, timeout=30) as v:
                async with v.stream("GET", path, headers={"Range": "bytes=0-"}) as r:
                    out["full_read_status"] = r.status_code
                    async for b in r.aiter_raw(1 << 20):
                        n += len(b)
        except httpx.HTTPError as e:
            out["full_read_status"] = type(e).__name__
        el = time.perf_counter() - s
        out["full_read_MBps"] = round(n / el / 1e6, 1) if n else 0
        ru1 = resource.getrusage(resource.RUSAGE_SELF)
        out["cpu_s"] = round((ru1.ru_utime + ru1.ru_stime) - (ru0.ru_utime + ru0.ru_stime), 2)
        out["wall_s"] = round(time.perf_counter() - t0, 2)
        out["maxrss_MB"] = round(ru1.ru_maxrss / 1024, 1)
    finally:
        await http._client.aclose()
        http._client = old
        app_srv.should_exit = True
        await app_task
        up_task.cancel()
    print("BENCH " + json.dumps(out))
