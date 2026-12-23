"""TorBox HLS playlists: rewriting them so no credential reaches a browser, and serving them without the wait.

TorBox takes 1 to 4 seconds to answer for a playlist, every time. The list is complete from the start (it's a finished
film), so with "never send video through this server" on, the rewritten copy is kept for a while: preparing a film
fetches it once, and Play gets it at once.
"""

import asyncio
import base64
import hashlib
import logging
import re
import zlib
from urllib.parse import unquote, urljoin, urlsplit

import httpx
from fastapi import HTTPException

from . import settings_store as store
from .rds import redis
from .relay import open_upstream

log = logging.getLogger("marquee.hls")

STREAM_TTL = 3600  # how long a TorBox stream and its playlist are reused

PLAYLIST_MAX = 2 << 20
_URI_ATTR = re.compile(r'URI="([^"]*)"')
_PAIRED = ("#EXTINF", "#EXT-X-STREAM-INF", "#EXT-X-BYTERANGE")


def _relay_ref(ref: str, host: str, base_dir: str) -> str | None:
    """Map one playlist reference to a path under this relay, or None when it can't be relayed safely.
    Relative references resolve against the relay route by themselves; absolute same-folder ones are made relative;
    anything else (another host or folder) would either leak the token or bypass the relay."""
    if "://" not in ref and not ref.startswith("/"):
        return None if ".." in ref else ref
    if ref.startswith(host + base_dir):
        ref = ref[len(host + base_dir):]
    elif ref.startswith(base_dir):
        ref = ref[len(base_dir):]
    else:
        return None
    return None if ".." in ref else ref


async def _safe_ref(ref: str, host: str, base_dir: str, embeds_secret) -> str | None:
    """Relay path for a reference, keeping its own query (per-segment CDN signatures) unless the query carries the
    account credential; then it's dropped and the relay re-adds the stored playlist query server-side."""
    path, _, q = ref.partition("?")
    r = _relay_ref(path, host, base_dir)
    if r is None or await embeds_secret(r):
        return None
    return f"{r}?{q}" if q and not await embeds_secret(q) else r


async def rewrite_playlist(text: str, origin, base_dir: str, embeds_secret, direct_segments: bool = False) -> str:
    """Rewrite an HLS playlist so every URI (media lines and URI="..." attributes in EXT-X-KEY, EXT-X-MAP,
    EXT-X-MEDIA, EXT-X-I-FRAME-STREAM-INF, ...) goes through this relay. A reference that can't be relayed, or
    would still carry a credential to the browser, is dropped together with the tag that describes it, so the
    playlist keeps its structure. Credentials in query strings are not needed: the relay re-adds the stored query."""
    host = f"{origin.scheme}://{origin.netloc}"
    lines: list[str] = []
    for line in text.splitlines():
        if line.startswith("#"):
            bad = False

            refs = {}
            for m in _URI_ATTR.finditer(line):
                refs[m.group(1)] = await _safe_ref(m.group(1), host, base_dir, embeds_secret)
            if any(v is None for v in refs.values()):
                bad = True
            new = _URI_ATTR.sub(lambda m: f'URI="{refs[m.group(1)]}"' if refs.get(m.group(1)) else m.group(0), line)
            if bad or await embeds_secret(new):
                if new.startswith("#EXT-X-KEY") or new.startswith("#EXT-X-MAP"):
                    # Without its key or init segment nothing after it plays: fail clearly instead of silently.
                    raise HTTPException(502, {"code": "UPSTREAM", "message": "TorBox's playlist can't be relayed safely."})
                continue
            lines.append(new)
            continue
        if not line.strip():
            continue
        r = await _safe_ref(line.strip(), host, base_dir, embeds_secret)
        if r is None:
            while lines and lines[-1].startswith(_PAIRED):  # drop the tags that described the removed entry
                lines.pop()
            continue
        # Experimental direct TorBox HLS segment delivery (admin setting, off by default). The browser then fetches
        # these .ts files straight from TorBox's CDN, so they skip the invite and device checks on this server.
        if not direct_segments:
            lines.append(r)
            continue
        target = urljoin(host + base_dir, r)
        parsed = urlsplit(target)
        hostname = parsed.hostname or ""
        if (
            parsed.scheme == "https"
            and parsed.netloc == origin.netloc
            and hostname.endswith((".tb-cdn.io", ".tb-cdn.st"))
            and parsed.path.startswith(base_dir)
            and parsed.path.lower().endswith(".ts")
            and not parsed.query
            and not parsed.fragment
            and not parsed.username
            and not parsed.password
            and "%" not in parsed.path
            and ".." not in parsed.path
            and await embeds_secret(unquote(target)) is False
        ):
            lines.append(target)
        else:
            lines.append(r)
    return "\n".join(lines) + "\n"


def _key(url: str) -> str:
    return "hlspl:" + hashlib.sha256(url.encode()).hexdigest()  # a digest: the URL carries the account key


def _all_direct(text: str) -> bool:
    """Every media line is a full CDN address, so nothing would have to come through this server."""
    media = [line for line in text.splitlines() if line and not line.startswith("#")]
    return bool(media) and all(line.startswith("https://") or line.split("?")[0].endswith(".m3u8") for line in media)


async def playlist(stream_url: str, path: str, query: str = "") -> str | None:
    """The browser-safe playlist at `path` in this stream's folder, or None when TorBox can't serve it.
    For "never send video through this server": a playlist with any segment that isn't direct is refused."""
    origin = urlsplit(stream_url)
    base_dir = origin.path.rsplit("/", 1)[0] + "/"
    q = query or origin.query
    target = f"{origin.scheme}://{origin.netloc}{base_dir}{path}" + (f"?{q}" if q else "")
    key = _key(target)
    if hit := await redis.get(key):
        return zlib.decompress(base64.b64decode(hit)).decode()
    try:
        up = await open_upstream("GET", target, {}, httpx.Timeout(15.0, read=30.0))
    except httpx.HTTPError as e:
        log.warning("playlist failed: %s", type(e).__name__)  # never the text: it can contain the keyed URL
        return None
    try:
        if up.status_code != 200:
            log.warning("playlist answered %s", up.status_code)
            return None
        body = bytearray()
        async for chunk in up.aiter_bytes():
            body += chunk
            if len(body) > PLAYLIST_MAX:
                return None
    except httpx.HTTPError as e:
        log.warning("playlist failed: %s", type(e).__name__)
        return None
    finally:
        await up.aclose()
    text = body.decode("utf-8", "replace")
    account = await store.torbox_key()

    async def secret(s: str) -> bool:  # asked for every line, thousands of times: read the setting just once
        return bool(account) and account in s

    if not text.lstrip().startswith("#EXTM3U"):
        return None
    try:
        out = await rewrite_playlist(text, origin, base_dir, secret, direct_segments=True)
    except HTTPException:
        return None
    if not _all_direct(out):
        log.warning("playlist refused: some segments can't be fetched directly")
        return None
    if "#EXT-X-ENDLIST" in out or "#EXT-X-STREAM-INF" in out:  # complete: it won't change
        await redis.set(key, base64.b64encode(zlib.compress(out.encode(), 6)).decode(), ex=STREAM_TTL)
    return out


async def ready(stream_url: str) -> bool:
    """Whether TorBox really serves this stream. Also leaves the playlist ready for the browser."""
    return await playlist(stream_url, urlsplit(stream_url).path.rsplit("/", 1)[-1]) is not None


_early: set[asyncio.Task] = set()


def convert_early(stream_url: str, at: float) -> None:
    """Have TorBox convert the piece at `at` seconds while it still writes the playlist, which takes seconds. The name
    is a guess (5-second pieces, video1.ts first); a wrong one costs nothing, the player asks again by itself."""
    async def ask() -> None:
        try:
            up = await open_upstream("GET", urljoin(stream_url, f"video{int(max(at, 0) // 5) + 1}.ts"), {"Range": "bytes=0-0"}, httpx.Timeout(15.0))
            await up.aclose()  # only the headers: no video comes here
        except Exception as e:  # noqa: BLE001  (only a head start)
            log.info("no early piece: %s", type(e).__name__)

    t = asyncio.create_task(ask())
    _early.add(t)
    t.add_done_callback(_early.discard)


def _piece_at(text: str, at: float) -> str | None:
    t = dur = 0.0
    last = None
    for line in text.splitlines():
        if line.startswith("#EXTINF:"):
            dur = float(re.split(r"[,\s]", line[8:], maxsplit=1)[0] or 0)
        elif line and not line.startswith("#"):
            last, t = line, t + dur
            if at < t:
                break
    return last


async def touch(stream_url: str, at: float) -> bool:
    """Make TorBox convert the piece at `at` seconds. Only the answer's headers are read: no video comes here.
    False when it didn't (429: it is busy converting other films)."""
    text = await playlist(stream_url, urlsplit(stream_url).path.rsplit("/", 1)[-1])
    piece = _piece_at(text, at) if text else None
    if not piece or not piece.startswith("https://"):
        return False
    try:
        up = await open_upstream("GET", piece, {"Range": "bytes=0-0"}, httpx.Timeout(15.0))
        await up.aclose()
        return up.status_code in (200, 206)
    except httpx.HTTPError as e:
        log.info("first piece not ready: %s", type(e).__name__)
        return False
