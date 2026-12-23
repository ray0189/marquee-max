"""Turn (hash, season, episode) into something a browser can play."""

import json
import mimetypes
from urllib.parse import urlsplit

from collections.abc import Awaitable, Callable

from fastapi import HTTPException

from .config import cfg

from .adult import is_adult
from .language import english_track
from . import advanced, cachekeys, hls, library, security, settings_store as store
from .providers import registry
from .providers.errors import ProviderError, ProviderNotCached
from .rds import redis
from .release import parse, pick_file


def _err(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message})


async def _excluded(info_hash: str) -> set[str]:
    """Providers the recovery ladder has put on cool-down for this hash (Phase 4)."""
    try:
        from . import recovery

        return await recovery.excluded_providers(info_hash)
    except ImportError:  # pragma: no cover
        return set()


async def locate(info_hash: str, season: int | None, episode: int | None, film: tuple[str, int | None] | None = None,
                 provider: str | None = None, cached_only: bool = False) -> tuple[dict, dict]:
    """Return (item, chosen file); item["provider"] names the provider that holds it. Adds the torrent to an
    account only if needed. Providers are tried in the configured order (or `provider` alone when given)."""
    item = await library.item_by_hash(info_hash)
    lib_name = await library.provider_name()
    if item and provider and provider != lib_name:
        item = None
    if item:
        item = {**item, "provider": lib_name}
    else:
        item = await _from_providers(info_hash, provider, cached_only)
    if is_adult(item.get("name") or "", (film or ("", None))[0]):
        raise _err(404, "NOT_THIS_FILM", "This release isn't the film. Pick another source.")
    f = pick_file(item["files"], season, episode, *(film or (None, None)))
    if not f:
        what = f"S{season:02d}E{episode:02d}" if season is not None and episode is not None else "a video file"
        raise _err(404, "FILE_NOT_FOUND", f"Couldn't find {what} in this release. Try another source.")
    return item, f


async def _from_providers(info_hash: str, only: str | None, cached_only: bool = False) -> dict:
    q = await store.quality()
    allow_uncached = q["allow_uncached_add"] and not q["cached_only"] and not cached_only
    ps = await registry.ordered()
    if only:
        ps = [p for p in ps if p.name == only]
    elif len(ps) > 1 and (skip := await _excluded(info_hash)):
        ps = [p for p in ps if p.name not in skip] or ps
    if not ps:
        ps = [registry.get("torbox")]  # nothing configured: TorBox answers with its usual "no key" error
    lib_name = await library.provider_name()
    errors: list[Exception] = []
    for p in ps:
        hit = await redis.get(f"pv:item:{p.name}:{info_hash}")
        if hit:
            return {**json.loads(hit), "provider": p.name}
        try:
            return await _add_on(p, info_hash, allow_uncached, lib_name)
        except (HTTPException, ProviderError) as e:
            errors.append(e)
            if len(ps) == 1:
                raise
    raise errors[0]


async def _add_on(p, info_hash: str, allow_uncached: bool, lib_name: str) -> dict:
    if p.supports("cache_check"):
        cached = (await registry.call(p, "cached_status", [info_hash])).get(info_hash.lower(), False)
        if not cached and not allow_uncached:
            raise _err(409, "NOT_CACHED", f"This source isn't cached on {p.label}. Pick another one.")
        try:
            # Known to be cached: add it as cached-only, which TorBox doesn't count against its hourly limit.
            full = await registry.call(p, "add", info_hash, cached)
        except ProviderNotCached:
            raise _err(409, "NOT_CACHED", f"This source isn't cached on {p.label}. Pick another one.") from None
    else:
        try:
            full = await registry.call(p, "add", info_hash, not allow_uncached)
        except ProviderNotCached:
            raise _err(409, "NOT_CACHED", f"This source isn't cached on {p.label}. Pick another one.") from None
    if full is None:
        raise _err(409, "QUEUED", f"{p.label} queued this download. Try again in a few minutes.")
    if p.name == lib_name:
        item = await library.put_item(full or {})
    else:
        item = library._slim(full or {})
        if item:
            await redis.setex(f"pv:item:{p.name}:{info_hash}", 6 * 3600, json.dumps(item))
    if not item:
        raise _err(409, "DOWNLOADING", f"{p.label} is still downloading this one. Try again shortly.")
    return {**item, "provider": p.name}


def _mime(name: str) -> str:
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    # Chromium plays H.264/AAC in Matroska when labelled as mp4; labelling it mkv makes players refuse it.
    return {"mkv": "video/mp4", "mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/mp4", "webm": "video/webm"}.get(
        ext, mimetypes.guess_type(name)[0] or "video/mp4"
    )


def _short(name: str) -> str:
    return name.rsplit("/", 1)[-1]


async def play(
    info_hash: str,
    season: int | None,
    episode: int | None,
    mode: str,
    ip: str,
    audio_index: int | None = None,
    subtitle_index: int | None = None,
    link_id: int = 0,
    film: tuple[str, int | None] | None = None,
    device_id: int = 0,
    provider: str | None = None,
    max_height: int | None = None,
    fresh: bool = False,
    cached_only: bool = False,
    check: Callable[[str], Awaitable[None]] | None = None,
    start: float | None = None,
) -> dict:
    """mode "auto" picks for the browser: TorBox's HLS stream when video may not pass through this server, the file
    otherwise. The answer's "mode" says which it was. `fresh` makes a new stream instead of reusing a recent one. `check` is called
    with TorBox's own address of the stream (it carries the account key), when that works. `start`: where the viewer begins, in seconds."""
    item, f = await locate(info_hash, season, episode, film, provider, cached_only)
    hints = parse(_short(f["name"]), item["name"]).to_dict()
    direct_only = await advanced.no_server_video()
    if mode == "auto":
        mode = "hls" if direct_only and item["provider"] == "torbox" else "direct"
    base = {"file": {"name": _short(f["name"]), "size": f["size"]}, "hints": hints, "mode": mode}
    p = registry.get(item["provider"])
    if p.name != "torbox":
        return await _play_other(p, item, f, base, info_hash, mode, audio_index, subtitle_index, link_id, device_id)
    tb = p  # TorBox: exactly the pre-provider-layer flow (same Redis keys, same responses)

    if mode == "direct":
        # Resolve once for the viewer's nearest CDN. Never send account credentials to the player.
        ck = cachekeys.torbox_cdn(item["id"], f["id"], ip)
        url = await redis.get(ck)
        if not url:
            url = await registry.call(tb, "download_url", item["id"], f["id"], ip or None)
            await redis.setex(ck, 480, url)
        proxy = f"/api/media/{security.sign_media(item['id'], f['id'], link_id, device_id)}" if await advanced.relay_fallback() else None
        if await tb.embeds_secret(url):
            if not proxy:
                raise _err(409, "DIRECT_LINK_UNAVAILABLE",
                           "TorBox returned a link containing the account key. Direct streaming cannot use it safely. "
                           "Try another source, or ask the owner to enable server relay fallback.")
            return {**base, "url": proxy, "proxy": proxy, "mime": _mime(f["name"]), "proxied": True}
        return {**base, "url": url, **({"proxy": proxy} if proxy else {}), "mime": _mime(f["name"]), "proxied": False}

    en_key = f"hlsen:{info_hash}:{f['id']}"
    if audio_index is None and (known := await redis.get(en_key)) is not None:
        audio_index = int(known)  # this file's English track, found on an earlier play
    if max_height and 0 < (hints.get("resolution") or 0) <= max_height:
        max_height = None  # already small enough: the same stream as the original size
    ck = f"hls:{info_hash}:{f['id']}:{audio_index}:{subtitle_index}" + (f":{max_height}" if max_height else "")
    raw = None if fresh else await redis.get(ck)
    if raw:
        s = json.loads(raw)
    else:
        s = await registry.call(tb, "stream", item["id"], f["id"], audio_index, subtitle_index, max_height)
        if s.get("size") and f["size"] and s["size"] != f["size"]:
            # The file list from before the film was added (TorBox.add) numbered its files differently: use the real one.
            full = await registry.call(tb, "item", item["id"])
            now = await library.put_item(full or {})
            if now and now["files"] != item["files"]:
                return await play(info_hash, season, episode, mode, ip, audio_index, subtitle_index, link_id, film, device_id, provider,
                                  max_height, fresh, cached_only, check, start)
        if audio_index is None and s["hls_url"]:
            # TorBox defaults to the file's first audio track, which in multi-language releases is often a dub.
            # Start on English when the file has it (cached under its own key like any explicit choice).
            eng = english_track(s["audios"])
            if eng not in (None, 0):
                await redis.setex(en_key, 86400, str(eng))
                return await play(info_hash, season, episode, mode, ip, eng, subtitle_index, link_id, film, device_id, provider,
                                  max_height, fresh, cached_only, check, start)
        if not s["hls_url"]:
            raise _err(502, "NO_HLS", "TorBox couldn't prepare a transcoded stream for this file.")
        await redis.setex(ck, hls.STREAM_TTL if direct_only else 1200, json.dumps(s))
        if direct_only and start is not None:
            hls.convert_early(s["hls_url"], start)
    url = s["hls_url"]
    if direct_only and not await hls.ready(url):
        # TorBox made a stream it can't serve (seen with some files at their original size). One more try at
        # 1080p, then say so, and the player moves to another source.
        await redis.delete(ck)
        if max_height != 1080:
            return await play(info_hash, season, episode, mode, ip, audio_index, subtitle_index, link_id, film, device_id,
                              provider, 1080, True, cached_only, check, start)
        raise _err(502, "NO_HLS", "TorBox couldn't prepare a stream for this file.")
    if direct_only and check:
        await check(url)
    if await tb.embeds_secret(url):
        # Same rule as direct play: a URL carrying the account key never reaches a browser. Serve the playlist
        # and its segments through this server under an opaque id instead.
        url = await _hls_relay(url, link_id, device_id)
    return {
        **base,
        "url": url,
        "mime": "application/x-mpegurl",
        "audios": s["audios"],
        "subtitles": s["subtitles"],
        "needs_transcoding": s["needs_transcoding"],
    }


async def _hls_relay(url: str, link_id: int, device_id: int) -> str:
    if not await advanced.relay_fallback() and not await advanced.no_server_video():
        raise _err(409, "MEDIA_RELAY_DISABLED", "This stream requires server relay. Choose another source to stream directly from TorBox.")
    pid = security.new_token()[:24]
    await redis.setex(f"hlsproxy:{pid}", 6 * 3600, json.dumps({"url": url, "link": link_id, "device": device_id}))
    return f"/api/hls/{pid}/{_short(urlsplit(url).path) or 'index.m3u8'}"


async def _play_other(p, item: dict, f: dict, base: dict, info_hash: str, mode: str, audio_index: int | None,
                      subtitle_index: int | None, link_id: int, device_id: int) -> dict:
    """Any provider other than TorBox. Same response shape as TorBox's, plus "provider"."""
    from .providers import media

    base = {**base, "provider": p.name, "transcodes": p.supports("transcoding")}
    if mode == "direct":
        ck = f"pv:dl:{p.name}:{item['id']}:{f['id']}"
        raw = await redis.get(ck)
        if not raw:
            raw = await registry.call(p, "download_url", item["id"], f["id"], None)
            await redis.setex(ck, 480, raw)
        proxy = f"/api/pmedia/{media.sign(p.name, item['id'], f['id'], link_id, device_id)}"
        no_relay = await advanced.no_server_video()
        # A link with a secret in it, or one the provider ties to the server's IP, is relayed by this server
        # (the same account, used from the same place it was generated: no IP games).
        if await p.embeds_secret(raw) or p.capabilities.get("ip_independent_urls") == "unsupported":
            if no_relay:
                raise _err(409, "DIRECT_LINK_UNAVAILABLE", f"{p.label}'s link for this file only works through this server, which is turned off. Try another source.")
            return {**base, "url": proxy, "proxy": proxy, "mime": _mime(f["name"]), "proxied": True}
        return {**base, "url": raw, **({} if no_relay else {"proxy": proxy}), "mime": _mime(f["name"])}

    if not p.supports("transcoding"):
        raise _err(409, "NO_TRANSCODE", f"{p.label} can't transcode files. Try another source or the other player.")
    ck = f"pv:hls:{p.name}:{info_hash}:{f['id']}:{audio_index}:{subtitle_index}"
    raw = await redis.get(ck)
    if raw:
        s = json.loads(raw)
    else:
        s = await registry.call(p, "stream", item["id"], f["id"], audio_index, subtitle_index)
        if not s.get("hls_url"):
            raise _err(502, "NO_HLS", f"{p.label} couldn't prepare a transcoded stream for this file.")
        await redis.setex(ck, 1200, json.dumps(s))
    url = s["hls_url"]
    if await p.embeds_secret(url):
        url = await _hls_relay(url, link_id, device_id)
    return {**base, "url": url, "mime": "application/x-mpegurl", "audios": s.get("audios") or [],
            "subtitles": s.get("subtitles") or [], "needs_transcoding": s.get("needs_transcoding")}
