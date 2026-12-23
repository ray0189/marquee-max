"""Get a film ready before Play is pressed: TorBox's stream made, its playlist fetched.

Only with "never send video through this server" on. Rules, so that browsing never gets in the way of watching:
- only films TorBox already has cached (preparing never starts a download),
- one at a time per invite link, at most 20 in 10 minutes,
- at most 30 films an hour are added to the TorBox library for it, for everyone together,
- everything stops for as long as TorBox asks when it says "too many requests".
What it added and nobody played within two days is removed again, and nothing else ever is.
"""

import json
import logging
import time
from datetime import datetime, timezone

from fastapi import HTTPException

from . import library, limiter, playback, torbox
from .providers import registry
from .providers.errors import ProviderError
from .rds import redis

log = logging.getLogger("marquee.prepare")

ADDS_PER_HOUR = 30
PER_LINK = 20  # in 10 minutes
KEEP_S = 48 * 3600
ADDED = "prep:added"  # torrent hash -> {"id", "at"}: only what this module added


async def run(info_hash: str, season: int | None, episode: int | None, ip: str, link_id: int,
              film: tuple[str, int | None] | None, device_id: int, max_height: int | None = None, start: float | None = None) -> dict | None:
    """The same answer /play gives, or None. Never raises for anything TorBox or a limit says."""
    if await redis.exists(torbox.PAUSE_KEY):
        return None
    busy = f"prep:busy:{link_id}"
    if not await redis.set(busy, "1", nx=True, ex=45):
        return None
    try:
        await limiter.acquire(redis, f"prep:link:{link_id}", PER_LINK, 600_000)
        new = await library.item_by_hash(info_hash) is None
        if new:
            providers = await registry.ordered()
            if not providers or providers[0].name != "torbox":
                return None  # Play would use another provider first
            if not (await registry.call(providers[0], "cached_status", [info_hash])).get(info_hash, False):
                return None
            await limiter.acquire(redis, "prep:add", ADDS_PER_HOUR, 3_600_000)
        started = time.time()
        try:
            return await playback.play(info_hash, season, episode, "auto", ip, None, None, link_id, film, device_id,
                                       provider="torbox" if new else None, max_height=max_height, cached_only=True, start=start)
        finally:
            if new:  # also when the stream failed: the film may have been added before that
                await remember(info_hash, started)
    except limiter.RateLimited:
        return None
    except (HTTPException, ProviderError) as e:
        log.info("not prepared: %s %s", getattr(e, "code", None) or type(e).__name__, getattr(e, "status", None) or getattr(e, "status_code", ""))
        return None
    finally:
        await redis.delete(busy)


async def remember(info_hash: str, started: float) -> None:
    item = await library.item_by_hash(info_hash)
    if item:
        await redis.hset(ADDED, info_hash, json.dumps({"id": item["id"], "at": started}))


async def keep(info_hash: str) -> None:
    """Somebody played it: it stays."""
    await redis.hdel(ADDED, info_hash.lower())


def _made_at(item: dict) -> float | None:
    try:
        d = datetime.fromisoformat(str(item.get("created_at")).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp()


async def cleanup() -> int:
    """Remove what was prepared and never played. An item is deleted only when TorBox still lists it under the same
    id and hash, and says it was created when this module added it: one the owner already had is left alone."""
    removed = 0
    for h, raw in (await redis.hgetall(ADDED)).items():
        rec = json.loads(raw)
        if time.time() - rec["at"] < KEEP_S or await redis.sismember("standby:hashes", h):
            continue  # recent, or kept ready on purpose (standby.py)
        try:
            item = await torbox.mylist_one(int(rec["id"]))
        except (torbox.TorBoxRateLimited, torbox.TorBoxAuthError):
            raise  # try again next hour
        except ProviderError:
            item = None  # already gone from the account
        made = _made_at(item) if item else None
        ours = bool(item) and str(item.get("hash") or "").lower() == h and made is not None and abs(made - rec["at"]) < 300
        # Claimed first: a Play at this moment has already taken the record away, and then the film stays.
        if not await redis.hdel(ADDED, h) or not ours:
            continue
        await torbox.delete_torrent(int(rec["id"]))
        await library.forget(h)
        removed += 1
    return removed
