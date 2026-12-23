"""Films kept ready to play before anyone opens them, so that Play starts at once.

The background worker keeps a TorBox stream standing by for the titles people here are likeliest to press: what each of
them is in the middle of (or their next episode), then the top of the home page. Opening such a title gets its stream
in one quick request (`answer`), without waiting for the source search, the TorBox library or the stream.

Only with "never send video through this server" on. It follows the rules of prepare.py: cached films only, a budget of
its own for library additions, a full stop when TorBox says "too many requests", and removal of what nobody played.

TorBox converts only about two films at once on an account (measured on Pro, December 2026): a third gets 429 for every
piece that isn't converted yet, until one of the others has been quiet for some 10 seconds. Pieces already converted
are always served. So nothing is converted here while anyone is watching (only streams whose opening is already
converted are renewed then), and each film's opening is converted just once.
"""

import asyncio
import json
import logging
import time
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import select

from . import advanced, hls, library, limiter, playback, prepare, resolver, tmdb, torbox
from .db import SessionLocal
from .models import History, Link, utcnow
from .providers import registry
from .providers.errors import ProviderError
from .rds import redis
from .release import parse, browser_friendly

log = logging.getLogger("marquee.standby")

EVERY_S = 600
ADDS_PER_HOUR = 30
RENEW_S = 1500  # a stream with less time left than this is made again
MISS_S = 6 * 3600  # nothing playable was found: look again after this
PER_LINK = 2
RECENT_DAYS = 21
FINISHED = 0.94
PAUSE_BETWEEN_S = 15.0  # lets TorBox free the slot the last film used
WATCHING_S = 180  # the player saves its place every 15 s; it can also be paused, with a full buffer
HASHES = "standby:hashes"

Target = tuple[str, int, int | None, int | None, float]  # type, id, season, episode, position


def _key(mt: str, tid: int, season: int | None, episode: int | None) -> str:
    return f"standby:{mt}:{tid}:{season or 0}:{episode or 0}"


def _opening(info_hash: str, season: int | None, episode: int | None, at: float) -> str:
    return f"standby:opened:{info_hash}:{season or 0}:{episode or 0}:{int(at)}"


async def _watching() -> list[Target]:
    async with SessionLocal() as db:
        rows = (await db.execute(
            select(History).join(Link, Link.id == History.link_id)
            .where(Link.revoked_at.is_(None), History.updated_at > utcnow() - timedelta(days=RECENT_DAYS))
            .order_by(History.updated_at.desc()).limit(100)
        )).scalars().all()
    out: list[Target] = []
    taken: dict[int, int] = {}
    for h in rows:
        done = h.duration > 0 and h.position / h.duration >= FINISHED
        if done or taken.get(h.link_id, 0) >= PER_LINK or (h.media_type == "tv" and (h.season is None or h.episode is None)):
            continue
        taken[h.link_id] = taken.get(h.link_id, 0) + 1
        out.append((h.media_type, h.tmdb_id, h.season, h.episode, h.position))
    return out


async def _popular() -> list[tuple[str, int]]:
    """The top of the home page (routes/watch.py), its big banner first."""
    rows = await asyncio.gather(
        tmdb.req("/trending/all/day", ttl=3600), tmdb.req("/movie/popular", ttl=3600), tmdb.req("/tv/popular", ttl=3600),
        return_exceptions=True)
    trending, films, series = (tmdb.cards(r.get("results", []), mt) if isinstance(r, dict) else []
                               for r, mt in zip(rows, (None, "movie", "tv")))
    mixed = [c for pair in zip(films, series) for c in pair]
    return [(c["type"], c["id"]) for c in [*trending[:8], *mixed]]


async def targets(limit: int) -> list[Target]:
    out: list[Target] = []
    seen: set[tuple] = set()

    def add(t: Target) -> None:
        if t[:4] not in seen and len(out) < limit:
            seen.add(t[:4])
            out.append(t)

    for t in await _watching():
        add(t)
    for mt, tid in await _popular():
        if len(out) >= limit:
            break
        if mt == "movie":
            add((mt, tid, None, None, 0))
        else:
            try:
                seasons = (await tmdb.meta(mt, tid)).get("seasons") or []
            except Exception:  # noqa: BLE001  (one title TMDB can't answer for)
                continue
            if seasons:
                add((mt, tid, seasons[0]["number"], 1, 0))  # what the title page opens on
    return out


async def anyone_watching() -> bool:
    async with SessionLocal() as db:
        saved = await db.scalar(select(History.id).where(History.updated_at > utcnow() - timedelta(seconds=WATCHING_S)).limit(1))
    return saved is not None or await redis.zcount("plays", time.time() - WATCHING_S, "+inf") > 0


def choose(items: list[dict]) -> list[dict]:
    """Sources that suit every device, best first: cached, at most 1080p, H.264 and of a normal size when there is
    one. TorBox makes these faster than 4K, and one stream then serves phones and big screens alike."""
    def fits(i: dict) -> bool:
        return bool(i.get("cached")) and browser_friendly(parse(i["title"], ""))

    def rank(i: dict) -> tuple:
        r = i["release"]
        return (r["resolution"] == 1080, r["codec"] in ("avc", "h264", "x264"), not r["hdr"], i["size"] < 15e9, i["score"])

    return sorted((i for i in items if fits(i)), key=rank, reverse=True)[:3]


async def _sources(meta: dict, season: int | None, episode: int | None) -> list[dict]:
    items: list[dict] = []
    async with asyncio.timeout(30):
        async for ev in resolver.resolve(meta, season, episode, ""):
            if ev.get("type") == "streams":
                items = ev["items"]
    await resolver.remember_offered(meta, season, episode, [i["hash"] for i in items])
    return items


async def _make(info_hash: str, meta: dict, season: int | None, episode: int | None, at: float) -> bool:
    new = await library.item_by_hash(info_hash) is None
    if new:
        await limiter.acquire(redis, "standby:add", ADDS_PER_HOUR, 3_600_000)
    film = (meta.get("title") or "", meta.get("year")) if meta["type"] == "movie" else None
    opening = _opening(info_hash, season, episode, at)
    first_at = None if await redis.exists(opening) else at
    started = time.time()
    try:
        await playback.play(info_hash, season, episode, "auto", "", film=film, provider="torbox" if new else None,
                            fresh=True, cached_only=True, first_at=first_at)
        await redis.set(opening, "1", ex=86400)
        return True
    except (HTTPException, ProviderError) as e:
        log.info("not standing by: %s", getattr(e, "code", None) or type(e).__name__)
        return False
    finally:
        if new:
            await prepare.remember(info_hash, started)


async def _one(t: Target, quiet: bool) -> bool:
    """Returns whether TorBox was asked for anything."""
    mt, tid, season, episode, at = t
    key = _key(mt, tid, season, episode)
    if await redis.ttl(key) > RENEW_S or await redis.exists(key + ":none"):
        return False
    kept = await redis.get(key + ":last")
    if not quiet and not (kept and await redis.exists(_opening(kept, season, episode, at)) and await library.item_by_hash(kept)):
        return False
    meta = await tmdb.meta(mt, tid)
    if not meta.get("imdb_id"):
        return False
    hashes = [i["hash"] for i in choose(await _sources(meta, season, episode))]
    if kept and kept in hashes:  # stay with the same one: it is in the library already
        hashes = [kept, *(h for h in hashes if h != kept)]
    if not quiet:
        hashes = hashes[:1] if hashes[:1] == [kept] else []
        if not hashes:
            return False
    for h in hashes:
        if await redis.exists(torbox.PAUSE_KEY):
            return True
        if await _make(h, meta, season, episode, at):
            await redis.set(key, h, ex=hls.STREAM_TTL)
            await redis.set(key + ":last", h, ex=86400)
            return True
    if not quiet:
        return True
    await redis.set(key + ":none", "1", ex=MISS_S)
    return True


async def tick() -> int:
    """Bring the list up to date. Returns how many titles are standing by."""
    d = (await advanced.get()).delivery
    providers = await registry.ordered()
    if not d.no_server_video or not d.standby_titles or not providers or providers[0].name != "torbox":
        await redis.delete(HASHES)
        return 0
    todo = await targets(d.standby_titles)
    for t in todo:
        if await redis.exists(torbox.PAUSE_KEY):
            break
        try:
            made = await _one(t, quiet=not await anyone_watching())
        except limiter.RateLimited:
            break
        except (torbox.TorBoxRateLimited, torbox.TorBoxAuthError):
            raise
        except Exception as e:  # noqa: BLE001  (one title must not stop the others)
            log.info("standby skipped one title: %s", type(e).__name__)
            made = True
        if made:
            await asyncio.sleep(PAUSE_BETWEEN_S)
    hashes = [h for h in await redis.mget([_key(*t[:4]) for t in todo]) if h] if todo else []
    async with redis.pipeline(transaction=True) as p:  # what prepare.cleanup leaves alone
        p.delete(HASHES)
        if hashes:
            p.sadd(HASHES, *hashes)
            p.expire(HASHES, 6 * 3600)
        await p.execute()
    return len(hashes)


async def ready_hash(mt: str, tid: int, season: int | None, episode: int | None) -> str | None:
    return await redis.get(_key(mt, tid, season, episode))
