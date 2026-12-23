"""Titles kept ready to play before anyone opens them (app/standby.py)."""

import json
import time

import pytest
from sqlalchemy import delete

from app import advanced, hls, limiter, prepare, rds, resolver, standby, tmdb, torbox
from app.db import SessionLocal
from app.models import History
from tests.mockhttp import j, mock_http
from tests.test_auth import client, join, make_link, _db, _flush  # noqa: F401  (fixtures)
from tests.test_fast_playback import CDN, H, KEY, TorBox, _on, fast, torrent  # noqa: F401  (fixtures)

META = {"id": 5, "type": "movie", "title": "Film", "year": 2024, "imdb_id": "tt5"}


def item(h=H, cached=True, **rel):
    title = rel.pop("title", "Film.2024.1080p.WEB-DL.x264.mkv")
    return {"hash": h, "title": title, "cached": cached, "size": rel.pop("size", 4e9), "score": rel.pop("score", 1),
            "release": {"resolution": 1080, "codec": "avc", "hdr": [], **rel}}


@pytest.fixture(autouse=True)
async def _no_history(_db):
    async with SessionLocal() as db:  # other test files share the database
        await db.execute(delete(History))
        await db.commit()


@pytest.fixture
def one_film(monkeypatch):
    async def meta(mt, tid):
        return {**META, "type": mt, "id": tid}

    async def resolve(m, s, e, ip):
        yield {"type": "streams", "final": True, "items": [item()], "hidden": 0}

    async def popular():
        return [("movie", 5)]

    monkeypatch.setattr(tmdb, "meta", meta)
    monkeypatch.setattr(resolver, "resolve", resolve)
    monkeypatch.setattr(standby, "_popular", popular)
    monkeypatch.setattr(standby, "PAUSE_BETWEEN_S", 0)


class Cdn(TorBox):
    pieces = 0
    busy = False

    def __call__(self, req):
        if req.url.path.endswith(".ts"):
            assert req.headers["range"] == "bytes=0-0"
            self.pieces += 1
            return j({}, 429 if self.busy else 206)
        return super().__call__(req)


async def test_a_title_standing_by_opens_with_one_request(one_film):
    tb = Cdn()
    _, tok = await make_link()
    with mock_http(tb):
        assert await standby.tick() == 1
        assert tb.pieces == 1 and len(tb.adds) == 1
        made = len(tb.streams)
        async with client() as c:
            await join(c, tok)
            r = (await c.post("/api/ready", json={"media_type": "movie", "tmdb_id": 5, "max_height": 1080})).json()
            other = (await c.post("/api/ready", json={"media_type": "movie", "tmdb_id": 6})).json()
        assert r["hash"] == H and r["result"]["mode"] == "hls" and KEY not in json.dumps(r)
        assert other == {"hash": None, "result": None}
        await standby.tick()  # still fresh: nothing to do
        assert tb.pieces == 1
        assert len(tb.streams) - made <= 1


async def test_a_stream_is_renewed_before_it_runs_out(one_film):
    tb = Cdn()
    with mock_http(tb):
        await standby.tick()
        n = len(tb.streams)
        await rds.redis.expire("standby:movie:5:0:0", standby.RENEW_S - 1)
        await standby.tick()
    assert len(tb.streams) == n + 1 and len(tb.adds) == 1
    assert tb.pieces == 1  # the opening is converted once, not on every renewal


@pytest.mark.parametrize("off", ["setting", "zero", "paused", "someone here"])
async def test_does_nothing_when_it_should_not(one_film, off):
    if off == "setting":
        await fast(False)
    elif off == "zero":
        cur = await advanced.get()
        cur.delivery.standby_titles = 0
        await advanced.put(cur)
    elif off == "someone here":
        _, tok = await make_link()
        async with client() as c:
            await join(c, tok)
            assert (await c.get("/api/me")).status_code == 200
    else:
        await rds.redis.set(torbox.PAUSE_KEY, "1")
    with mock_http(Cdn()) as calls:
        assert await standby.tick() == 0
    assert not calls


async def test_library_additions_have_a_budget(one_film, monkeypatch):
    monkeypatch.setattr(standby, "ADDS_PER_HOUR", 1)
    await limiter.acquire(rds.redis, "standby:add", 1, 3_600_000)
    tb = Cdn()
    with mock_http(tb):
        assert await standby.tick() == 0
    assert not tb.adds


async def test_cleanup_keeps_what_is_standing_by(one_film):
    tb = Cdn()
    with mock_http(tb):
        await standby.tick()
        rec = json.loads(await rds.redis.hget(prepare.ADDED, H))
        rec["at"] -= prepare.KEEP_S + 10
        tb.has = torrent(created_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(rec["at"])))
        await rds.redis.hset(prepare.ADDED, H, json.dumps(rec))
        assert await prepare.cleanup() == 0 and not tb.deleted
        await rds.redis.delete(standby.HASHES)
        assert await prepare.cleanup() == 1 and tb.deleted == [7]


async def test_what_people_are_watching_comes_first(one_film):
    lid, _ = await make_link()
    async with SessionLocal() as db:
        db.add(History(link_id=lid, media_type="tv", tmdb_id=9, season=2, episode=3, position=100, duration=1000))
        db.add(History(link_id=lid, media_type="movie", tmdb_id=8, position=990, duration=1000))  # finished
        await db.commit()
    assert await standby.targets(5) == [("tv", 9, 2, 3, 100), ("movie", 5, None, None, 0)]
    assert len(await standby.targets(1)) == 1


def test_choice_suits_every_device():
    big = item("b" * 40, title="Film.2024.2160p.REMUX.mkv", resolution=2160, codec="hevc", score=99)
    small = item("c" * 40, title="Film.2024.720p.x264.mkv", resolution=720, score=50)
    assert [i["hash"] for i in standby.choose([big, small, item("d" * 40, cached=False), item()])] == [H, "c" * 40]


def test_the_right_piece_is_found():
    text = "#EXTM3U\n#EXTINF:5.0,\na\n#EXTINF:5.0,\nb\n#EXTINF:2,\nc\n"
    assert [hls._piece_at(text, t) for t in (0, 4.9, 5, 11, 99)] == ["a", "a", "b", "c", "c"]


async def test_a_film_added_seconds_ago_is_waited_for(monkeypatch):
    """TorBox answers 404 / ITEM_NOT_FOUND for a moment after adding: that must not fail the play."""
    from tests.test_fast_playback import play
    from app.providers import torbox as provider

    async def nap(_):
        return None

    monkeypatch.setattr(provider.asyncio, "sleep", nap)
    tb, seen = TorBox(), {"mylist": 0, "createstream": 0}

    def slow(req):
        end = req.url.path.rsplit("/", 1)[-1]
        if end in seen:
            seen[end] += 1
            if seen[end] <= 2:
                return j({"detail": "Not Found"}, 404) if end == "mylist" else j({"success": False, "error": "ITEM_NOT_FOUND"}, 404)
        return tb(req)

    with mock_http(slow):
        assert (await play())["mode"] == "hls"
    assert seen["mylist"] >= 3 and seen["createstream"] >= 3


async def test_while_someone_is_here_only_converted_openings_are_renewed(one_film):
    tb = Cdn()
    with mock_http(tb):
        await standby.tick()
        await rds.redis.set("site:active", "1")
        n = len(tb.streams)
        await rds.redis.delete("standby:movie:5:0:0")
        assert await standby.tick() == 1
        assert len(tb.streams) == n + 1 and tb.pieces == 1 and len(tb.adds) == 1


async def test_an_opening_torbox_was_too_busy_for_is_tried_again(one_film):
    tb = Cdn()
    tb.busy = True
    with mock_http(tb):
        await standby.tick()
        tb.busy = False
        await rds.redis.delete("standby:movie:5:0:0")
        await standby.tick()
        await rds.redis.delete("standby:movie:5:0:0")
        await standby.tick()
    assert tb.pieces == 2
