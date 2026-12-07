from __future__ import annotations

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker


class Base(DeclarativeBase):
    pass


def make_engine(url: str) -> Engine:
    if url.startswith("sqlite"):
        # Request threads share the engine; SQLite file access is serialised by SQLite itself.
        return create_engine(url, connect_args={"check_same_thread": False, "timeout": 30})
    return create_engine(url, pool_pre_ping=True)


def make_sessionmaker(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)


def init_db(engine: Engine) -> None:
    from . import models  # noqa: F401  (register tables)

    Base.metadata.create_all(engine)
    _add_missing_columns(engine)
    with Session(engine) as s:
        if s.get(models.Counter, 1) is None:
            s.add(models.Counter(id=1, value=0))
            s.commit()


# Columns added after the first deploy. create_all() only creates missing tables, so existing databases get
# these with ALTER TABLE (works on SQLite and Postgres). Add new columns here, never rename or drop.
_ADDED_COLUMNS = {
    "users": [("is_admin", "BOOLEAN NOT NULL DEFAULT FALSE"), ("username", "VARCHAR(40)"), ("password_hash", "TEXT")],
    "invites": [("created_by", "INTEGER")],
}
# Indexes for added columns (NULLs never collide in a unique index, on SQLite or Postgres).
_ADDED_INDEXES = ["CREATE UNIQUE INDEX IF NOT EXISTS ix_users_username ON users (username)"]


def _add_missing_columns(engine: Engine) -> None:
    insp = inspect(engine)
    with engine.begin() as conn:
        for table, cols in _ADDED_COLUMNS.items():
            have = {c["name"] for c in insp.get_columns(table)}
            for name, ddl in cols:
                if name not in have:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))
        for ddl in _ADDED_INDEXES:
            conn.execute(text(ddl))
