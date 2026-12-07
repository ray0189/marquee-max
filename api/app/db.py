from collections.abc import AsyncIterator

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from .config import cfg

import os

# The application name lets the offline restore helper see whether any other Marquee process is still connected
# (it refuses to replace data under a running API or worker). MARQUEE_DB_APPNAME is set by that helper itself.
_connect_args = (
    {"server_settings": {"application_name": os.environ.get("MARQUEE_DB_APPNAME", "marquee-app")}}
    if cfg.database_url.startswith("postgresql+asyncpg") else {}
)
_pool = {"pool_size": cfg.db_pool_size, "max_overflow": cfg.db_max_overflow} if cfg.database_url.startswith("postgresql") else {}
engine = create_async_engine(cfg.database_url, pool_pre_ping=True, connect_args=_connect_args, **_pool)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def init_db() -> None:
    from . import models, ops_models  # noqa: F401  (register tables)

    async with engine.begin() as conn:
        if conn.dialect.name == "postgresql":
            # Two API workers and the worker process all start together; one at a time creates the schema
            # (the lock is released when this transaction ends).
            await conn.execute(text("SELECT pg_advisory_xact_lock(7240531)"))
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_add_missing_columns)
        await conn.run_sync(_record_legacy_deadline)


LEGACY_DEADLINE_KEY = "legacy_handles_until"
LEGACY_GRACE_HOURS = 24


def _record_legacy_deadline(conn) -> None:
    """The first start of this version fixes, once, when unbound legacy handles stop working: 24 h later.
    Stored in the database, so restarts and redeploys never move it."""
    from datetime import datetime, timedelta, timezone

    from sqlalchemy import text

    if conn.execute(text("SELECT 1 FROM app_state WHERE key = :k"), {"k": LEGACY_DEADLINE_KEY}).first():
        return
    until = datetime.now(timezone.utc) + timedelta(hours=LEGACY_GRACE_HOURS)
    conn.execute(text("INSERT INTO app_state (key, value, updated_at) VALUES (:k, :v, :t)"),
                 {"k": LEGACY_DEADLINE_KEY, "v": until.isoformat(), "t": datetime.now(timezone.utc)})


# (table, column, SQL type) added after a database may already exist. Additive and nullable only, so an older
# Marquee can still read the database (rollback safety).
ADDED_COLUMNS = [
    ("links", "token_enc", "TEXT"),
    ("devices", "prev_session_hash", "VARCHAR(64)"),
    ("devices", "rotated_at", "TIMESTAMP WITH TIME ZONE"),
]


def _add_missing_columns(conn) -> None:
    """create_all never alters existing tables; add columns introduced after a database was created."""
    from sqlalchemy import inspect, text

    if conn.dialect.name == "postgresql":
        # IF NOT EXISTS: the API runs two workers that start together and both get here.
        for table, col, typ in ADDED_COLUMNS:
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {col} {typ}"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_devices_prev_session_hash ON devices (prev_session_hash)"))
        return
    insp = inspect(conn)
    for table, col, typ in ADDED_COLUMNS:
        if col not in {c["name"] for c in insp.get_columns(table)}:
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {'TIMESTAMP' if 'TIME' in typ else typ}"))


async def get_db() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        yield session
