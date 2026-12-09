"""Settings, read from the environment (see docs/api.md)."""
from __future__ import annotations

import logging
import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

log = logging.getLogger("paperreels")

API_DIR = Path(__file__).resolve().parent.parent
VERSION = "0.1.0"

# Publisher image CDNs seen in the data. "*.x" entries match any subdomain of x.
DEFAULT_IMG_HOSTS = (
    "acs.silverchair-cdn.com",
    "pubs.acs.org",
    "onlinelibrary.wiley.com",
    "*.onlinelibrary.wiley.com",
    "media.springernature.com",
    "media.nature.com",
    "www.science.org",
    "www.cell.com",
    "ars.els-cdn.com",
    "pubs.rsc.org",
    "pmc-oa-opendata.s3.amazonaws.com",
    "cdn.bsky.app",
)


def normalize_db_url(url: str) -> str:
    """Neon/Render hand out postgres:// or postgresql:// URLs; SQLAlchemy needs the psycopg driver name."""
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


@dataclass
class Settings:
    secret_key: str
    database_url: str = "sqlite:///./paperreels.db"
    admin_token: str | None = None
    cors_origins: list[str] = field(default_factory=lambda: ["http://localhost:5173"])
    img_cache_dir: str = "./.imgcache"
    img_cache_max_bytes: int = 300 * 1024 * 1024
    img_cache_ttl: int = 3 * 86400
    img_hosts: tuple[str, ...] = DEFAULT_IMG_HOSTS
    trust_proxy: bool = False
    production: bool = False
    auth_rate_limit: int = 10
    auth_rate_window: float = 60.0

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ
        production = env.get("ENV", "").strip().lower() == "production"
        secret = env.get("SECRET_KEY", "").strip()
        if not secret:
            if production:
                raise RuntimeError("SECRET_KEY is required when ENV=production")
            secret = _dev_secret()
        extra = tuple(h.strip().lower() for h in env.get("IMG_ALLOWED_HOSTS", "").split(",") if h.strip())
        origins = [o.strip() for o in env.get("CORS_ORIGINS", "http://localhost:5173").split(",") if o.strip()]
        return cls(
            secret_key=secret,
            database_url=normalize_db_url(env.get("DATABASE_URL", "sqlite:///./paperreels.db")),
            admin_token=env.get("ADMIN_TOKEN") or None,
            cors_origins=origins,
            img_cache_dir=env.get("IMG_CACHE_DIR", "./.imgcache"),
            img_hosts=DEFAULT_IMG_HOSTS + extra,
            trust_proxy=env.get("TRUST_PROXY", "") == "1",
            production=production,
        )


def _dev_secret() -> str:
    """Dev only: generate once and persist, so stored (encrypted) login codes survive restarts."""
    path = API_DIR / ".secret_key"
    try:
        if path.exists():
            val = path.read_text(encoding="utf-8").strip()
            if val:
                return val
        val = secrets.token_urlsafe(48)
        path.write_text(val, encoding="utf-8")
        log.warning("SECRET_KEY not set: generated a dev key and saved it to %s (do not use in production)", path)
        return val
    except OSError:
        log.warning("SECRET_KEY not set and %s is not writable: using a random key for this process only", path)
        return secrets.token_urlsafe(48)
