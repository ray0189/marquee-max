"""Task 3: shared pre-warm cache key, relay fallback as an admin setting, direct .ts segment toggle."""

import inspect
from urllib.parse import urlsplit

import pytest

from app import advanced, cachekeys, playback, rds, resolver, settings_store
from app.config import cfg
from app.db import init_db
from app.routes.watch import rewrite_playlist


@pytest.fixture(scope="session", autouse=True)
async def _db():
    await init_db()


@pytest.fixture(autouse=True)
async def _clean():
    await rds.redis.flushall()
    settings_store._cache.clear()
    await advanced.reset()
    yield
    settings_store._cache.clear()
    await advanced.reset()


# --- pre-warm cache key -----------------------------------------------------------------------------------------


def test_prewarm_and_play_use_the_same_cache_key():
    assert cachekeys.torbox_cdn(7, 3, "1.2.3.4") == "play:cdn:v2:7:3:1.2.3.4"
    for mod in (resolver, playback):
        src = inspect.getsource(mod)
        assert "cachekeys.torbox_cdn(" in src
        assert 'f"play:' not in src  # no hand-built copy of the key left to drift


# --- relay fallback ---------------------------------------------------------------------------------------------


async def _set_delivery(**kw):
    cur = await advanced.get()
    cur.delivery = advanced.Delivery(**{**cur.delivery.model_dump(), **kw})
    await advanced.put(cur)
    settings_store._cache.clear()


async def test_relay_fallback_defaults_to_env(monkeypatch):
    await advanced.reset()
    monkeypatch.setattr(cfg, "torbox_relay_fallback", True)
    assert await advanced.relay_fallback() is True
    monkeypatch.setattr(cfg, "torbox_relay_fallback", False)
    assert await advanced.relay_fallback() is False


async def test_relay_fallback_admin_override(monkeypatch):
    monkeypatch.setattr(cfg, "torbox_relay_fallback", True)
    await _set_delivery(relay_fallback="off")
    assert await advanced.relay_fallback() is False
    monkeypatch.setattr(cfg, "torbox_relay_fallback", False)
    await _set_delivery(relay_fallback="on")
    assert await advanced.relay_fallback() is True


def test_relay_fallback_help_warns_about_bandwidth():
    label, help_ = advanced.META["delivery.relay_fallback"]
    assert "bandwidth" in help_.lower()
    meta = advanced.field_metadata()
    f = next(x for x in meta["delivery"] if x["key"] == "relay_fallback")
    assert f["type"] == "choice" and f["choices"] == ["env", "on", "off"] and f["default"] == "env"


# --- direct .ts segments ----------------------------------------------------------------------------------------

KEY = "tb-account-key-123"
CDN = urlsplit(f"https://store-1.tb-cdn.io/s/abc/index.m3u8?token={KEY}")
BASE = "/s/abc/"
PLAYLIST = "#EXTM3U\n#EXTINF:6.0,\nhttps://store-1.tb-cdn.io/s/abc/seg0.ts\n#EXTINF:6.0,\nseg1.ts\n"


async def _secret(s: str) -> bool:
    return KEY in s


async def test_segments_go_through_the_relay_by_default():
    out = await rewrite_playlist(PLAYLIST, CDN, BASE, _secret)
    assert "tb-cdn.io" not in out  # every segment is fetched through /api/hls, which checks invite and device
    assert "\nseg0.ts\n" in out and "\nseg1.ts\n" in out


async def test_direct_segments_only_when_enabled():
    out = await rewrite_playlist(PLAYLIST, CDN, BASE, _secret, direct_segments=True)
    assert "https://store-1.tb-cdn.io/s/abc/seg0.ts" in out


async def test_direct_segments_never_leak_the_key_or_leave_the_cdn():
    bad = "\n".join([
        "#EXTM3U",
        "#EXTINF:6.0,", f"https://store-1.tb-cdn.io/s/abc/seg0.ts?token={KEY}",  # credential in the query
        "#EXTINF:6.0,", "https://evil.example.com/s/abc/seg1.ts",  # another host
        "#EXTINF:6.0,", "https://store-1.tb-cdn.io/s/other/seg2.ts",  # outside this stream's folder
        "#EXTINF:6.0,", "https://store-1.tb-cdn.io/s/abc/seg3.m4s",  # not a .ts segment
    ]) + "\n"
    out = await rewrite_playlist(bad, CDN, BASE, _secret, direct_segments=True)
    assert KEY not in out and "evil.example.com" not in out
    assert "https://store-1.tb-cdn.io/s/other/" not in out and "https://store-1.tb-cdn.io/s/abc/seg3.m4s" not in out


async def test_direct_segments_never_for_a_non_torbox_host():
    origin = urlsplit("https://cdn.example.com/s/abc/index.m3u8")
    src = "#EXTM3U\n#EXTINF:6.0,\nhttps://cdn.example.com/s/abc/seg0.ts\n"
    out = await rewrite_playlist(src, origin, BASE, _secret, direct_segments=True)
    assert "cdn.example.com" not in out


def test_direct_segments_setting_is_off_and_warns():
    assert advanced.Delivery().direct_ts_segments is False
    assert "invite" in advanced.META["delivery.direct_ts_segments"][1]
