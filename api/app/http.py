import logging

import httpx

# httpx logs every request URL at INFO, and ours carry secrets (TMDB api_key=, TorBox requestdl token=).
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

_client: httpx.AsyncClient | None = None


def client() -> httpx.AsyncClient:
    """One shared async client (HTTP/2, pooled) for every outbound call."""
    global _client
    if _client is None:
        _client = httpx.AsyncClient(
            http2=True,
            timeout=httpx.Timeout(20.0, connect=8.0),
            limits=httpx.Limits(max_connections=100, max_keepalive_connections=30),
            headers={"User-Agent": "Marquee/1.0"},
            follow_redirects=False,
        )
    return _client


async def close() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


def pool_stats() -> dict:
    """Outbound connection pool health (counts only): total, busy, idle, and the limit."""
    if _client is None:
        return {"connections": 0, "busy": 0, "idle": 0, "limit": 0}
    try:
        pool = _client._transport._pool  # httpcore.AsyncConnectionPool
        conns = list(pool.connections)
        busy = sum(1 for c in conns if not c.is_idle())
        return {"connections": len(conns), "busy": busy, "idle": len(conns) - busy, "limit": pool._max_connections}
    except Exception:  # noqa: BLE001  (httpx internals moved: report nothing rather than fail health)
        return {}
