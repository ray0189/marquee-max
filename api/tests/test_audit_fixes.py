"""Regression tests for the December 2026 local audit fixes."""

from types import SimpleNamespace
from urllib.parse import urlsplit

import httpx
import pytest
from fastapi import HTTPException

from app import relay, security
from app.routes.watch import rewrite_playlist

KEY = "tb-account-key-123"
ORIGIN = urlsplit(f"https://hls.example.com/s/abc/master.m3u8?token={KEY}")
BASE = "/s/abc/"


async def _secret(s: str) -> bool:
    return KEY in s


async def _rw(text: str) -> str:
    return await rewrite_playlist(text, ORIGIN, BASE, _secret)


# --- HLS playlist relay ------------------------------------------------------------------------------------------


async def test_master_playlist_variants_and_audio_groups_are_relayed():
    src = "\n".join([
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English 5.1",CHANNELS="6",URI="https://hls.example.com/s/abc/audio_en.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000,CODECS="hvc1.2.4.L150.B0,ec-3",AUDIO="a"',
        "https://hls.example.com/s/abc/v0.m3u8",
        '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100000,URI="/s/abc/iframe.m3u8"',
    ])
    out = await _rw(src)
    assert 'URI="audio_en.m3u8"' in out and "\nv0.m3u8\n" in out and 'URI="iframe.m3u8"' in out
    assert "hls.example.com" not in out and 'CHANNELS="6"' in out  # multichannel metadata untouched


async def test_media_playlist_keeps_key_map_and_segment_queries_but_strips_credentials():
    src = "\n".join([
        "#EXTM3U", "#EXT-X-TARGETDURATION:6",
        '#EXT-X-MAP:URI="init.mp4"',
        '#EXT-X-KEY:METHOD=AES-128,URI="https://hls.example.com/s/abc/key.bin"',
        "#EXTINF:6.0,", "seg0.m4s?sig=cdnsig1",
        "#EXTINF:6.0,", f"seg1.m4s?token={KEY}",
        "#EXT-X-ENDLIST",
    ])
    out = await _rw(src)
    assert KEY not in out
    assert 'URI="init.mp4"' in out and 'URI="key.bin"' in out
    assert "seg0.m4s?sig=cdnsig1" in out  # per-segment CDN signature kept
    assert "\nseg1.m4s\n" in out  # credential query dropped; the relay re-adds the stored query server-side
    assert out.count("#EXTINF") == 2


async def test_foreign_host_entry_is_dropped_with_its_extinf():
    src = "#EXTM3U\n#EXTINF:6,\nhttps://evil.example.net/x.ts\n#EXTINF:6,\nok.ts\n#EXT-X-ENDLIST"
    out = await _rw(src)
    assert "evil" not in out and out.count("#EXTINF") == 1 and "ok.ts" in out


async def test_unrelayable_key_fails_loudly_instead_of_silent_black_screen():
    with pytest.raises(HTTPException) as ei:
        await _rw('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://keys.other.net/k"\n#EXTINF:6,\na.ts')
    assert ei.value.status_code == 502


async def test_path_traversal_refs_are_dropped():
    out = await _rw("#EXTM3U\n#EXTINF:6,\n../../other/a.ts\n#EXT-X-ENDLIST")
    assert ".." not in out and "#EXTINF" not in out


# --- relay headers ---------------------------------------------------------------------------------------------


def _resp(status, headers, url="https://cdn.example.com/f/Film.2160p.mkv"):
    return httpx.Response(status, headers=headers, request=httpx.Request("GET", url))


def test_accept_ranges_only_when_upstream_serves_ranges():
    assert relay.passthrough_headers(_resp(206, {"content-range": "bytes 0-1/2"}))["accept-ranges"] == "bytes"
    assert "accept-ranges" not in relay.passthrough_headers(_resp(200, {}))
    # Upstream already sends it: exactly one header, never "bytes, bytes".
    h = relay.passthrough_headers(_resp(206, {"accept-ranges": "bytes", "content-range": "bytes 0-1/2"}))
    assert [k for k in h if k.lower() == "accept-ranges"] == ["accept-ranges"]


def test_relay_content_type_matches_direct_play_for_generic_cdn_types():
    assert relay.media_type(_resp(200, {"content-type": "application/octet-stream"}), "/f/Film.mkv") == "video/mp4"
    assert relay.media_type(_resp(200, {"content-type": "video/webm"}), "/f/a.webm") == "video/webm"


def test_if_range_is_forwarded():
    req = SimpleNamespace(headers={"range": "bytes=10-", "if-range": '"etag1"'})
    assert relay.range_headers(req) == {"Range": "bytes=10-", "If-Range": '"etag1"'}


# --- client IP trust -------------------------------------------------------------------------------------------


def _req(peer, real):
    return SimpleNamespace(client=SimpleNamespace(host=peer), headers={"x-real-ip": real} if real else {})


def test_x_real_ip_trusted_only_from_private_proxy():
    assert security.client_ip(_req("172.18.0.5", "203.0.113.9")) == "203.0.113.9"  # Caddy on the compose net
    assert security.client_ip(_req("8.8.8.8", "1.2.3.4")) == "8.8.8.8"  # forged, direct from internet


# --- migration body cap ----------------------------------------------------------------------------------------


async def test_peer_body_read_is_capped_without_content_length():
    from app.routes.migration import _read_capped

    class R:
        headers = {}

        async def stream(self):
            for _ in range(10):
                yield b"x" * 1000

    with pytest.raises(HTTPException) as ei:
        await _read_capped(R(), 5000)
    assert ei.value.status_code == 413
