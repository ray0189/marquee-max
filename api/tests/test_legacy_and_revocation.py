import pytest
"""Legacy (unbound) media handles stop at a persistent deadline; removing a device takes effect at once."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import update

from app import devices, rds, security
from app.config import cfg
from app.db import LEGACY_DEADLINE_KEY, SessionLocal, init_db
from app.ops_models import AppState
from tests.test_auth import client, join, make_link


async def _deadline() -> datetime:
    async with SessionLocal() as s:
        return datetime.fromisoformat((await s.get(AppState, LEGACY_DEADLINE_KEY)).value)


async def _set_deadline(when: datetime) -> None:
    async with SessionLocal() as s:
        await s.execute(update(AppState).where(AppState.key == LEGACY_DEADLINE_KEY).values(value=when.isoformat()))
        await s.commit()
    devices._legacy_until = None


async def test_deadline_is_recorded_once_and_survives_restarts():
    await init_db()
    first = await _deadline()
    assert timedelta(hours=23) < first - datetime.now(timezone.utc) <= timedelta(hours=24)
    await init_db()  # a restart or redeploy
    await init_db()
    assert await _deadline() == first


@pytest.mark.usefixtures("relay_on")
async def test_legacy_handle_accepted_before_and_refused_after_the_deadline():
    await rds.redis.flushall()
    lid, _ = await make_link("legacy")
    legacy = security._media.dumps([5, 6, lid])  # the 3-field handle older versions issued
    try:
        await _set_deadline(datetime.now(timezone.utc) + timedelta(hours=1))
        assert await devices.device_ok(0)
        await _set_deadline(datetime.now(timezone.utc) - timedelta(seconds=1))
        assert not await devices.device_ok(0)
        async with client() as c:
            r = await c.get(f"/api/media/{legacy}")
        assert r.status_code == 401 and r.json()["detail"]["code"] == "DEVICE_REMOVED"
    finally:
        await _set_deadline(datetime.now(timezone.utc) + timedelta(hours=24))


@pytest.mark.usefixtures("relay_on")
async def test_admin_removing_a_device_stops_its_streams_immediately(monkeypatch):
    """No cache flush: the admin action itself must invalidate the cached device state."""
    await rds.redis.flushall()
    monkeypatch.setattr(cfg, "admin_token", "adm-token-123456")
    lid, tok = await make_link("revoke")
    async with client() as c:
        s = (await join(c, tok)).json()["session"]
        t = (await c.get("/api/url-token")).json()["token"]
    did = security.read_session_full(s).device_id
    sig = security.sign_media(1, 2, lid, did)
    assert await devices.device_ok(did)  # now cached as signed in
    async with client() as c:
        r = await c.delete(f"/api/admin/links/{lid}/devices/{did}", headers={"X-Admin-Token": "adm-token-123456"})
        assert r.status_code == 200
        assert (await c.get(f"/api/media/{sig}")).status_code == 401
        assert (await c.get("/api/subs/vtt", params={"mq_t": t, "u": "https://x.strem.io/a"})).status_code == 401
        assert (await c.get("/api/me", headers={"X-MQ-Session": s})).status_code == 401
