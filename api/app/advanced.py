"""Advanced, admin-configurable runtime settings (server-side: providers, worker and admin).

Stored as one JSON document under the settings key "advanced". Every field has a safe default, so a database
without the key behaves exactly like before. Validation is server-side (pydantic). `RESTART_REQUIRED` lists the
fields that only take effect after the API/worker restart; everything else applies within ~20 s (settings cache).
"""

from typing import Literal

from pydantic import BaseModel, Field

from . import settings_store as store

class Runtime(BaseModel):
    api_concurrency: int = Field(16, ge=1, le=128)  # outbound provider/indexer requests in flight per process
    worker_concurrency: int = Field(2, ge=1, le=16)
    library_sync_minutes: int = Field(5, ge=2, le=1440)  # worker: provider library re-index interval
    search_ingest_hours: int = Field(24, ge=6, le=168)  # worker: TMDB -> Meilisearch catalogue refresh interval


class Delivery(BaseModel):
    # "env" keeps TORBOX_RELAY_FALLBACK from .env, so an existing install behaves exactly as before.
    relay_fallback: Literal["env", "on", "off"] = "env"
    direct_ts_segments: bool = False  # experimental: browser fetches TorBox .ts segments straight from the CDN
    # Video never passes through this server: TorBox plays as HLS with every segment fetched from TorBox's CDN, and
    # all relays refuse video. Overrides both settings above. Off by default: an existing install is unchanged.
    no_server_video: bool = False
    standby_titles: int = Field(20, ge=0, le=40)  # with it: titles kept ready to play (standby.py)


class Advanced(BaseModel):
    # Server settings only. Next also had a "playback" section (engine, auto-switching, transcode preference...)
    # that the unified player doesn't read: removed (ADR 001). A stored value from Next is ignored on read.
    runtime: Runtime = Runtime()
    delivery: Delivery = Delivery()


RESTART_REQUIRED = {"runtime.worker_concurrency"}
KEY = "advanced"


async def get() -> Advanced:
    raw = await store.get(KEY)
    try:
        return Advanced(**(raw or {}))
    except Exception:  # noqa: BLE001  (a stored value from a newer/older version: fall back to defaults)
        return Advanced()


async def put(value: Advanced) -> None:
    await store.put(KEY, value.model_dump())


async def reset() -> Advanced:
    await store.remove(KEY)
    return Advanced()


SECTIONS = {"runtime": Runtime, "delivery": Delivery}

# Labels and tooltips for the admin panel. Ranges, defaults and choices come from the pydantic models themselves
# (see field_metadata), so the client mirrors the server's validation without a second copy of the numbers.
META: dict[str, tuple[str, str]] = {
    "runtime.api_concurrency": ("API request concurrency", "Outbound provider and indexer requests in flight per API process. Lower is gentler on a 1 vCPU server."),
    "runtime.worker_concurrency": ("Background worker concurrency", "Parallel jobs in the background worker (catalogue ingest). Read when the worker starts."),
    "runtime.library_sync_minutes": ("Library sync interval", "How often the worker re-reads the provider library, in minutes."),
    "delivery.relay_fallback": ("Relay video through this server", "When TorBox's link contains your account key, send the video through this server instead of refusing it. Needed for external apps like Infuse. Every byte then passes through the server: a whole film can be several GB of its bandwidth. \"Use .env\" follows TORBOX_RELAY_FALLBACK."),
    "delivery.direct_ts_segments": ("Direct TorBox segment delivery (experimental)", "Let browsers fetch TorBox HLS .ts segments straight from TorBox's CDN instead of through this server. Saves bandwidth, but those requests skip the invite and device checks: a revoked invite or removed device can keep loading segments it already knows. Off unless you accept that."),
    "delivery.no_server_video": ("Fast playback: never send video through this server", "Viewers get TorBox's stream straight from TorBox, prepared before they press Play. This server only sends the small playlist, and refuses to relay any video (this overrides the two settings above). TorBox converts the picture to H.264 with stereo sound; external apps get that stream too. A removed device can keep loading a stream it already opened. Needs TorBox Pro."),
    "delivery.standby_titles": ("Titles kept ready to play", "With fast playback on, the worker keeps this many titles ready so they start at once: what everyone is watching, then the top of the home page. It adds them to your TorBox library (only ones TorBox already has cached) and removes them after two days if nobody played them. 0 turns it off."),
    "runtime.search_ingest_hours": ("Search catalogue refresh", "How often the worker refreshes the local search index from TMDB, in hours."),
}

UNITS = {"runtime.library_sync_minutes": "min", "runtime.search_ingest_hours": "h"}


def field_metadata() -> dict:
    """Per-field label, help, type, default, choices and range, derived from the models (single source of truth)."""
    out: dict = {}
    for section, model in SECTIONS.items():
        props = model.model_json_schema().get("properties", {})
        fields = []
        for name, info in model.model_fields.items():
            path = f"{section}.{name}"
            p = props.get(name, {})
            label, help_ = META.get(path, (name.replace("_", " ").capitalize(), ""))
            f = {
                "key": name, "path": path, "label": label, "help": help_, "default": info.default,
                "type": {"boolean": "bool", "integer": "int", "number": "float", "string": "str"}.get(p.get("type", ""), "str"),
                "restart_required": path in RESTART_REQUIRED, "unit": UNITS.get(path, ""),
            }
            if "enum" in p:
                f["type"], f["choices"] = "choice", p["enum"]
            for k_json, k_out in (("minimum", "min"), ("maximum", "max"), ("maxLength", "max_length")):
                if k_json in p:
                    f[k_out] = p[k_json]
            fields.append(f)
        out[section] = fields
    return out


def changed_paths(old: Advanced, new: Advanced) -> list[str]:
    a, b = old.model_dump(), new.model_dump()
    return sorted(f"{s}.{k}" for s in b for k in b[s] if a.get(s, {}).get(k) != b[s][k])


async def reset_section(section: str) -> Advanced:
    cur = await get()
    if section == "runtime":
        cur.runtime = Runtime()
    elif section == "delivery":
        cur.delivery = Delivery()
    else:
        raise KeyError(section)
    await put(cur)
    return cur


async def relay_fallback() -> bool:
    """Whether /api/media and the HLS relay may send video through this server (admin setting, .env default)."""
    from .config import cfg

    delivery = (await get()).delivery
    if delivery.no_server_video:
        return False
    mode = delivery.relay_fallback
    return cfg.torbox_relay_fallback if mode == "env" else mode == "on"


async def direct_segments() -> bool:
    d = (await get()).delivery
    return d.direct_ts_segments or d.no_server_video


async def no_server_video() -> bool:
    return (await get()).delivery.no_server_video
