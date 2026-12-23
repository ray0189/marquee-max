"""Fast playback: "never send video through this server", prepared films, and TorBox's limits."""

import asyncio
import json
import time

import httpx
import pytest

from app import advanced, hls, library, limiter, playback, prepare, rds, resolver, settings_store, tmdb, torbox
from app.config import cfg
from tests.mockhttp import j, mock_http
from tests.test_auth import client, join, make_link, _db, _flush  # noqa: F401  (fixtures)

H = "a" * 40
KEY = "tb-secret-key-123"
CDN = "https://store-1.tb-cdn.io"


@pytest.fixture(autouse=True)
async def _on(monkeypatch):
    monkeypatch.setattr(cfg, "torbox_api_key", KEY)
    monkeypatch.setattr(cfg, "torbox_relay_fallback", True)
    settings_store._cache.clear()
    await fast(True)
    yield
    await advanced.reset()
    settings_store._cache.clear()


async def fast(on: bool):
    cur = await advanced.get()
    cur.delivery = advanced.Delivery(no_server_video=on)
    await advanced.put(cur)
    settings_store._cache.clear()


def torrent(tid=7, h=H, **kw):
    return {"id": tid, "hash": h, "name": "Film.2024.2160p.WEB-DL.HEVC", "size": 9_000, "created_at": iso(time.time()),
            "files": [{"id": 1, "name": "Film.2024.2160p.WEB-DL.HEVC.mkv", "size": 9_000, "mimetype": "video/x-matroska"}], **kw}


def iso(t: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


class TorBox:
    """A small stand-in for TorBox's API and CDN."""

    def __init__(self, broken_original=False, segment="{base}/seg{n}.ts", cached=True, status=200, has=None):
        self.broken, self.segment, self.cached, self.status = broken_original, segment, cached, status
        self.has = has or torrent()
        self.deleted: list[int] = []
        self.streams: list[dict] = []
        self.adds: list[str] = []

    def __call__(self, req: httpx.Request) -> httpx.Response:
        path, q = req.url.path, dict(req.url.params)
        if self.status == 429:
            return j({"success": False, "error": "RATE_LIMIT_EXCEEDED"}, 429, {"Retry-After": "120"})
        if path.endswith("/checkcached"):
            return j({"success": True, "data": [{"hash": H}] if self.cached else []})
        if path.endswith("/createtorrent"):
            self.adds.append(req.content.decode())
            if self.cached != "really" and self.cached is not True:
                return j({"success": False, "error": "DOWNLOAD_NOT_CACHED", "detail": "no"}, 404)
            return j({"success": True, "data": {"torrent_id": 7}})
        if path.endswith("/mylist"):
            return j({"success": True, "data": self.has})
        if path.endswith("/controltorrent"):
            self.deleted.append(json.loads(req.content)["torrent_id"])
            return j({"success": True, "data": None})
        if path.endswith("/createstream"):
            self.streams.append(q)
            res = q.get("chosen_resolution_index", "orig")
            return j({"success": True, "data": {"hls_url": f"{CDN}/s/{res}/index.m3u8?token={KEY}", "needs_transcoding": True, "metadata": {"audios": []}}})
        if path.endswith("/index.m3u8"):
            if self.broken and "/orig/" in path:
                return httpx.Response(400, text="nope")
            base = CDN + path.rsplit("/", 1)[0]
            segs = "".join(f"#EXTINF:5.0,\n{self.segment.format(base=base, n=n)}\n" for n in range(3))
            return httpx.Response(200, text=f"#EXTM3U\n{segs}#EXT-X-ENDLIST\n")
        raise AssertionError(f"unexpected request {req.method} {req.url.host}{path}")


async def play(**kw):
    return await playback.play(H, None, None, kw.pop("mode", "auto"), "1.1.1.1", link_id=1, film=("Film", 2024), device_id=2, **kw)


# --- the setting ------------------------------------------------------------------------------------------------


def test_off_by_default_so_an_existing_install_is_unchanged():
    assert advanced.Delivery().no_server_video is False


async def test_setting_overrides_the_relay_settings():
    assert await advanced.relay_fallback() is False and await advanced.direct_segments() is True
    await fast(False)
    assert await advanced.relay_fallback() is True and await advanced.direct_segments() is False


# --- no video through this server ---------------------------------------------------------------------------------


async def test_every_video_relay_refuses(monkeypatch):
    _, tok = await make_link()
    await rds.redis.set("hlsproxy:abc", json.dumps({"url": f"{CDN}/s/x/index.m3u8?token={KEY}", "link": 1, "device": 0}))
    async with client() as c:
        await join(c, tok)
        with mock_http(TorBox()) as calls:
            for path in ("/api/media/any", "/api/pmedia/any", "/api/hls/abc/seg0.ts", "/api/hls/abc/init.mp4"):
                r = await c.get(path)
                assert r.status_code == 409 and r.json()["detail"]["code"] == "MEDIA_RELAY_DISABLED", path
        assert not calls  # refused before anything was fetched


async def test_playlist_is_served_with_direct_segments_and_no_key():
    lid, tok = await make_link()
    async with client() as c:
        await join(c, tok)
        with mock_http(TorBox()) as calls:
            did = (await c.get("/api/me")).json().get("device_id") or 0
            res = await playback.play(H, None, None, "auto", "1.1.1.1", link_id=lid, film=("Film", 2024), device_id=did)
            assert res["mode"] == "hls" and res["url"].startswith("/api/hls/") and KEY not in json.dumps(res)
            r = await c.get(res["url"])
            again = await c.get(res["url"])
    assert r.status_code == 200 and r.text == again.text
    assert KEY not in r.text and r.text.count(f"{CDN}/s/orig/seg") == 3
    assert sum(q.url.path.endswith(".m3u8") for q in calls) == 1  # TorBox was asked once; the rest came from the copy
    assert KEY not in str([await rds.redis.get(k) for k in await rds.redis.keys("hlspl:*")])


@pytest.mark.parametrize("segment", ["https://elsewhere.example/seg{n}.ts", "{base}/seg{n}.ts?sig=abc", "{base}/seg{n}.mp4"])
async def test_a_stream_that_would_need_this_server_is_refused(segment):
    with mock_http(TorBox(segment=segment)), pytest.raises(Exception) as e:
        await play()
    assert e.value.detail["code"] == "NO_HLS"


async def test_auto_is_the_file_when_the_setting_is_off():
    await fast(False)

    def tb(req):
        if req.url.path.endswith("/requestdl"):
            return j({"success": True, "data": f"{CDN}/dl/x?token={KEY}"})
        return TorBox()(req)

    with mock_http(tb):
        res = await play()
    assert res["mode"] == "direct" and res["proxied"] is True and KEY not in json.dumps(res)


async def test_original_file_is_never_offered():
    def tb(req):
        if req.url.path.endswith("/requestdl"):
            return j({"success": True, "data": f"{CDN}/dl/x?token={KEY}"})
        return TorBox()(req)

    with mock_http(tb), pytest.raises(Exception) as e:
        await play(mode="direct")
    assert e.value.detail["code"] == "DIRECT_LINK_UNAVAILABLE" and KEY not in str(e.value.detail)


# --- stream choice ------------------------------------------------------------------------------------------------


async def test_broken_original_falls_back_to_1080p():
    tb = TorBox(broken_original=True)
    with mock_http(tb):
        res = await play()
    assert res["mode"] == "hls"
    assert [s.get("chosen_resolution_index") for s in tb.streams] == [None, "5"]


async def test_lighter_stream_is_kept_apart_and_reused():
    tb = TorBox()
    with mock_http(tb):
        await play()
        await play(max_height=1080)
        await play(max_height=1080)
        await play()
        assert [s.get("chosen_resolution_index") for s in tb.streams] == [None, "5"]
        await play(fresh=True)
    assert len(tb.streams) == 3


# --- adding to TorBox ---------------------------------------------------------------------------------------------


async def test_cached_film_is_added_as_cached_only_and_leaves_the_hourly_budget_alone():
    tb = TorBox()
    with mock_http(tb):
        await play()
    assert len(tb.adds) == 1 and "add_only_if_cached" in tb.adds[0]
    assert await rds.redis.zcard("rl:tb:add") == 0


async def test_stale_cached_answer_never_starts_a_download():
    await rds.redis.set(f"cached:{H}", "1")
    with mock_http(TorBox(cached=False)), pytest.raises(Exception) as e:
        await play()
    assert e.value.detail["code"] == "NOT_CACHED"
    assert await rds.redis.get(f"cached:{H}") == "0"


# --- preparing ----------------------------------------------------------------------------------------------------


async def prep(link=1, h=H):
    return await prepare.run(h, None, None, "1.1.1.1", link, ("Film", 2024), 2)


async def test_prepare_then_play_asks_torbox_for_nothing_new():
    tb = TorBox()
    with mock_http(tb) as calls:
        assert (await prep())["mode"] == "hls"
        n = len(calls)
        assert (await play())["mode"] == "hls"
        assert len(calls) == n


async def test_prepare_skips_uncached_films():
    tb = TorBox(cached=False)
    with mock_http(tb):
        assert await prep() is None
    assert not tb.adds and not tb.streams


async def test_prepare_stops_while_torbox_says_slow_down():
    with mock_http(TorBox(status=429)) as calls:
        assert await prep() is None
        n = len(calls)
        assert 60 < await rds.redis.ttl(torbox.PAUSE_KEY) <= 120
        assert await prep() is None
        assert len(calls) == n  # not asked again


async def test_prepare_budgets(monkeypatch):
    monkeypatch.setattr(prepare, "ADDS_PER_HOUR", 1)
    await limiter.acquire(rds.redis, "prep:add", 1, 3_600_000)  # used up
    tb = TorBox()
    with mock_http(tb):
        assert await prep() is None and not tb.adds
        assert (await play())["mode"] == "hls"  # Play is never held back by it
        assert (await prep())["mode"] == "hls"  # already in the library: nothing to add
        monkeypatch.setattr(prepare, "PER_LINK", 1)
        assert await prep() is None


async def test_prepare_is_one_at_a_time_per_link():
    await rds.redis.set("prep:busy:1", "1")
    with mock_http(TorBox()):
        assert await prep(link=1) is None
        assert await prep(link=2) is not None


async def test_prepare_routes(monkeypatch):
    async def meta(*_a, **_k):
        return {"title": "Film", "year": 2024, "imdb_id": "tt1", "type": "movie"}

    offered = True

    async def was_offered(*_a):
        return offered

    monkeypatch.setattr(tmdb, "meta", meta)
    monkeypatch.setattr(resolver, "was_offered", was_offered)
    _, tok = await make_link()
    body = {"media_type": "movie", "tmdb_id": 1, "hash": H, "mode": "auto"}
    async with client() as c:
        assert (await c.post("/api/prepare", json=body)).status_code == 401
        await join(c, tok)
        with mock_http(TorBox()):
            r = await c.post("/api/prepare", json=body)
            assert r.status_code == 200 and r.json()["result"]["mode"] == "hls"
            assert await rds.redis.hexists(prepare.ADDED, H)
            assert (await c.post("/api/prepare/used", json={"hash": H})).status_code == 200
            assert not await rds.redis.hexists(prepare.ADDED, H)
            offered = False
            assert (await c.post("/api/prepare", json=body)).status_code == 403
            assert (await c.post("/api/play", json=body)).status_code == 403
            offered = True
            await fast(False)
            assert (await c.post("/api/prepare", json=body)).json() == {"result": None}


# --- cleaning up --------------------------------------------------------------------------------------------------


async def aged(hours: float):
    raw = json.loads(await rds.redis.hget(prepare.ADDED, H))
    raw["at"] -= hours * 3600
    await rds.redis.hset(prepare.ADDED, H, json.dumps(raw))
    return raw["at"]


async def test_cleanup_removes_only_what_it_added_and_nobody_played():
    tb = TorBox()
    with mock_http(tb):
        await prep()
        await aged(47)
        assert await prepare.cleanup() == 0 and not tb.deleted
        tb.has = torrent(created_at=iso(await aged(2)))
        assert await prepare.cleanup() == 1 and tb.deleted == [7]
        assert await library.item_by_hash(H) is None


@pytest.mark.parametrize("other", [{"created_at": iso(1_700_000_000)}, {"h": "b" * 40}, {"created_at": None}])
async def test_cleanup_never_touches_an_item_that_may_be_the_owners(other):
    tb = TorBox()
    with mock_http(tb):
        await prep()
        at = await aged(60)
        tb.has = torrent(**{"created_at": iso(at), **other})
        assert await prepare.cleanup() == 0 and not tb.deleted
        assert not await rds.redis.hexists(prepare.ADDED, H)


async def test_cleanup_leaves_films_already_in_the_library():
    await library.put_item(torrent())
    tb = TorBox()
    with mock_http(tb):
        assert (await prep())["mode"] == "hls"
    assert not await rds.redis.hexists(prepare.ADDED, H)


async def test_playlist_failure_is_not_remembered():
    with mock_http(lambda r: httpx.Response(500)):
        assert await hls.playlist(f"{CDN}/s/x/index.m3u8?token={KEY}", "index.m3u8") is None
    assert not await rds.redis.keys("hlspl:*")


async def test_a_new_film_does_not_wait_for_torbox_to_list_it():
    """The file ids are known from the cache check, and the playlist check reads the account key once, not per line."""
    from app import settings_store as st

    await fast(True)
    tb, paths, reads = TorBox(), [], []

    def h(req):
        paths.append(req.url.path.rsplit("/", 1)[-1])
        if req.url.path.endswith("/checkcached") and req.url.params.get("list_files"):
            return j({"success": True, "data": [{k: v for k, v in torrent().items() if k != "id"}]})
        if req.url.path.endswith("/index.m3u8"):
            segs = "".join(f"#EXTINF:5.0,\n{CDN}{req.url.path.rsplit('/', 1)[0]}/seg{n}.ts\n" for n in range(1500))
            return httpx.Response(200, text=f"#EXTM3U\n{segs}#EXT-X-ENDLIST\n")
        return tb(req)

    real = st.torbox_key

    async def counted():
        reads.append(1)
        return await real()

    st.torbox_key = counted
    try:
        with mock_http(h):
            res = await play(cached_only=True)
    finally:
        st.torbox_key = real
    assert res["mode"] == "hls" and KEY not in json.dumps(res)
    assert "mylist" not in paths and paths.count("createtorrent") == 1
    assert len(reads) < 20
    assert (await library.item_by_hash(H))["id"] == 7


async def test_a_file_numbered_differently_after_adding_is_found_again():
    await fast(True)
    tb = TorBox(has=torrent(files=[{"id": 1, "name": "extra.mkv", "size": 50, "mimetype": "video/x-matroska"},
                                   {"id": 2, "name": "Film.2024.2160p.WEB-DL.HEVC.mkv", "size": 9_000, "mimetype": "video/x-matroska"}]))
    asked = []

    def h(req):
        if req.url.path.endswith("/checkcached") and req.url.params.get("list_files"):
            return j({"success": True, "data": [torrent()]})
        if req.url.path.endswith("/createstream"):
            fid = req.url.params["file_id"]
            asked.append(fid)
            return j({"success": True, "data": {"hls_url": f"{CDN}/s/{fid}/index.m3u8?token={KEY}", "size": 50 if fid == "1" else 9_000, "metadata": {"audios": []}}})
        return tb(req)

    with mock_http(h):
        assert (await play(cached_only=True))["mode"] == "hls"
    assert asked == ["1", "2"]


async def test_the_first_piece_is_asked_for_while_the_playlist_is_written():
    await fast(True)
    tb, pieces = TorBox(), []

    def h(req):
        if req.url.path.endswith(".ts"):
            pieces.append((req.url.path, req.headers.get("range"), req.url.query))
            return httpx.Response(206, content=b"x")
        return tb(req)

    with mock_http(h):
        await play(cached_only=True, start=62.0)
        await asyncio.gather(*hls._early)
    assert pieces == [("/s/orig/video13.ts", "bytes=0-0", b"")]


async def test_the_app_is_told_when_torbox_converts_everything():
    _, tok = await make_link()
    async with client() as c:
        await join(c, tok)
        assert (await c.get("/api/me")).json()["converted"] is True
        await fast(False)
        assert (await c.get("/api/me")).json()["converted"] is False
