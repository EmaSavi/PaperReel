from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import AfterValidator, BaseModel
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import Settings
from ..deps import current_device, get_db, get_settings, rate_limit_auth
from ..models import Device, Invite, User, utcnow
from ..security import (PASSWORD_MAX, PASSWORD_MIN, consteq, encrypt_code, hash_password, hash_value, new_login_code,
                        new_token, normalize_invite, normalize_login, normalize_username, verify_password)

router = APIRouter(prefix="/api/auth", dependencies=[Depends(rate_limit_auth)])


def _trim(v: str) -> str:
    v = " ".join(v.split())
    if not 1 <= len(v) <= 40:
        raise ValueError("must be 1-40 characters")
    return v


Name = Annotated[str, AfterValidator(_trim)]


def _device_name(v: str | None) -> str:
    v = " ".join((v or "").split())
    return v[:40] or "Device"


class RedeemIn(BaseModel):
    invite_code: str
    # Display name; defaults to the username.
    name: Name | None = None
    device_name: str | None = None
    # Optional for old clients; the app always sends both.
    username: str | None = None
    password: str | None = None


class PasswordLoginIn(BaseModel):
    username: str
    password: str
    device_name: str | None = None


def check_credentials(db: Session, username: str | None, password: str | None, user_id: int | None = None) -> str:
    """Validate a new username + password pair; returns the normalised username. 409 if the name is taken."""
    u = normalize_username(username or "")
    if u is None:
        raise HTTPException(400, "Username: 3-30 letters, digits, dots, dashes or underscores")
    if not password or not PASSWORD_MIN <= len(password) <= PASSWORD_MAX:
        raise HTTPException(400, f"Password: {PASSWORD_MIN}-{PASSWORD_MAX} characters")
    taken = db.query(User).filter(User.username == u).one_or_none()
    if taken is not None and taken.id != user_id:
        raise HTTPException(409, "That username is taken")
    return u


def user_json(user: User) -> dict:
    return {"id": user.id, "name": user.name, "username": user.username, "is_admin": bool(user.is_admin)}


class LoginIn(BaseModel):
    login_code: str
    device_name: str | None = None


def _new_device(db: Session, settings: Settings, user_id: int, name: str | None) -> str:
    token = new_token()
    db.add(Device(user_id=user_id, name=_device_name(name), token_hash=hash_value(settings.secret_key, "token", token)))
    return token


@router.post("/redeem")
def redeem(body: RedeemIn, db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    norm = normalize_invite(body.invite_code)
    if norm is None:
        raise HTTPException(400, "Malformed invite code")
    inv = db.query(Invite).filter(Invite.code_hash == hash_value(settings.secret_key, "invite", norm)).one_or_none()
    if inv is None:
        raise HTTPException(404, "Unknown invite code")
    now = utcnow()
    if inv.used_at is not None or inv.expires_at <= now:
        raise HTTPException(410, "Invite code already used or expired")
    username = None
    if body.username is not None or body.password is not None:
        username = check_credentials(db, body.username, body.password)
    name = body.name or username
    if not name:
        raise HTTPException(400, "Give a name or a username")
    code = new_login_code()
    user = User(name=name, login_code_hash=hash_value(settings.secret_key, "login", code.replace("-", "")),
                login_code_enc=encrypt_code(settings.secret_key, code), username=username,
                password_hash=hash_password(body.password) if username else None)
    db.add(user)
    try:
        db.flush()
    except IntegrityError:  # two sign-ups raced for the same username
        db.rollback()
        raise HTTPException(409, "That username is taken")
    # Atomic single-use claim: only one concurrent redeem can flip used_at from NULL.
    claimed = db.execute(
        update(Invite).where(Invite.id == inv.id, Invite.used_at.is_(None)).values(used_at=now, used_by=user.id)
    ).rowcount
    if claimed != 1:
        db.rollback()
        raise HTTPException(410, "Invite code already used or expired")
    token = _new_device(db, settings, user.id, body.device_name)
    db.commit()
    return {"token": token, "login_code": code, "user": user_json(user)}


@router.post("/login")
def login(body: LoginIn, db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    norm = normalize_login(body.login_code)
    user = None
    if norm is not None:
        h = hash_value(settings.secret_key, "login", norm)
        user = db.query(User).filter(User.login_code_hash == h).one_or_none()
        if user is not None and not consteq(user.login_code_hash, h):
            user = None
    if user is None:
        raise HTTPException(401, "Invalid login code")
    token = _new_device(db, settings, user.id, body.device_name)
    db.commit()
    return {"token": token, "user": user_json(user)}


@router.post("/password")
def password_login(body: PasswordLoginIn, db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    u = normalize_username(body.username)
    user = db.query(User).filter(User.username == u).one_or_none() if u else None
    # verify_password does the same work for unknown users, so timing does not reveal which usernames exist
    if not verify_password(body.password[:PASSWORD_MAX], user.password_hash if user else None) or user is None:
        raise HTTPException(401, "Wrong username or password")
    token = _new_device(db, settings, user.id, body.device_name)
    db.commit()
    return {"token": token, "user": user_json(user)}


@router.post("/logout", status_code=204)
def logout(ud=Depends(current_device), db: Session = Depends(get_db)):
    db.query(Device).filter(Device.id == ud[1].id).delete()
    db.commit()
    return Response(status_code=204)
