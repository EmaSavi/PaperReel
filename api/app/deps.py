from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta

from fastapi import Depends, Header, HTTPException, Request
from sqlalchemy.orm import Session

from .config import Settings
from .models import Device, User, utcnow
from .security import consteq, hash_value


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_db(request: Request) -> Iterator[Session]:
    with request.app.state.sessionmaker() as session:
        yield session


def client_ip(request: Request) -> str:
    if request.app.state.settings.trust_proxy:
        xff = request.headers.get("x-forwarded-for", "")
        first = xff.split(",")[0].strip()
        if first:
            return first
    return request.client.host if request.client else "unknown"


def rate_limit_auth(request: Request) -> None:
    if not request.app.state.limiter.allow(client_ip(request)):
        raise HTTPException(429, "Too many requests, try again in a minute", headers={"Retry-After": "60"})


def _bearer(authorization: str | None) -> str:
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() == "bearer" and value.strip():
            return value.strip()
    raise HTTPException(401, "Missing or invalid token", headers={"WWW-Authenticate": "Bearer"})


def current_device(
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> tuple[User, Device]:
    token = _bearer(authorization)
    dev = db.query(Device).filter(Device.token_hash == hash_value(settings.secret_key, "token", token)).one_or_none()
    user = db.get(User, dev.user_id) if dev else None
    if dev is None or user is None:
        raise HTTPException(401, "Missing or invalid token", headers={"WWW-Authenticate": "Bearer"})
    now = utcnow()
    if now - dev.last_seen_at >= timedelta(minutes=1):
        dev.last_seen_at = now
        db.commit()
    return user, dev


def require_admin(
    x_admin_token: str | None = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> None:
    if not settings.admin_token:
        raise HTTPException(404, "Admin routes are disabled")
    if not x_admin_token or not consteq(x_admin_token, settings.admin_token):
        raise HTTPException(401, "Invalid admin token")
