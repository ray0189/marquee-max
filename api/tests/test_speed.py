"""Speed test endpoint and the wider link pre-warm."""

import json

from app import resolver
from tests.test_auth import client, join, make_link, _db, _flush  # noqa: F401  (fixtures)


async def test_speedtest_needs_an_invite():
    async with client() as c:
        assert (await c.get("/api/speedtest")).status_code == 401


async def test_speedtest_size_is_capped_and_incompressible():
    _, tok = await make_link()
    async with client() as c:
        assert (await join(c, tok)).status_code == 200
        r = await c.get("/api/speedtest?bytes=300000")
        assert r.status_code == 200 and len(r.content) == 300000
        assert r.headers["cache-control"] == "no-store"
        assert len(set(r.content[:4096])) > 200  # random bytes, not zeros a proxy could compress
        big = await c.get("/api/speedtest?bytes=999999999")
        assert len(big.content) == 8 * 1024 * 1024
        tiny = await c.get("/api/speedtest?bytes=1")
        assert len(tiny.content) == 16 * 1024


async def test_speedtest_is_rate_limited_per_link():
    _, tok = await make_link()
    async with client() as c:
        await join(c, tok)
        codes = [(await c.get("/api/speedtest?bytes=16384")).status_code for _ in range(13)]
        assert codes[:12] == [200] * 12 and codes[12] == 429


async def test_cached_list_still_prewarms_top_sources(monkeypatch):
    calls = []
    monkeypatch.setattr(resolver, "_prewarm", lambda top, *a, **k: calls.append(top["hash"]) or _noop())
    items = [{"hash": f"{i:040x}"} for i in range(5)]
    meta = {"imdb_id": "tt1", "type": "movie", "title": "X", "year": 2026}
    await resolver.redis.setex(f"streams:{resolver.CACHE_VERSION}:tt1:0:0", 60, json.dumps({"items": items, "hidden": 0}))
    events = [e async for e in resolver.resolve(meta, None, None, "1.2.3.4")]
    assert events[-1]["type"] == "done"
    import asyncio
    await asyncio.sleep(0)
    assert calls == [it["hash"] for it in items[: resolver.PREWARM_TOP]]


async def _noop():
    return None
