from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..admin import create_invites, delete_user, list_invites, list_users
from ..config import Settings
from ..deps import current_device, get_db, get_settings, rate_limit_auth
from ..models import Device, iso
from ..security import PASSWORD_MAX, decrypt_code, encrypt_code, hash_password, hash_value, new_login_code, verify_password
from .auth import check_credentials

router = APIRouter(prefix="/api/me")


@router.get("")
def me(ud=Depends(current_device), db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    user, dev = ud
    devices = db.query(Device).filter(Device.user_id == user.id).order_by(Device.id).all()
    return {
        "user": {"id": user.id, "name": user.name, "created_at": iso(user.created_at), "is_admin": bool(user.is_admin),
                 "username": user.username, "has_password": user.password_hash is not None},
        "login_code": decrypt_code(settings.secret_key, user.login_code_enc),
        "devices": [
            {"id": d.id, "name": d.name, "created_at": iso(d.created_at), "last_seen_at": iso(d.last_seen_at),
             "current": d.id == dev.id}
            for d in devices
        ],
    }


@router.post("/login-code/rotate")
def rotate(ud=Depends(current_device), db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    user, _ = ud
    code = new_login_code()
    user.login_code_hash = hash_value(settings.secret_key, "login", code.replace("-", ""))
    user.login_code_enc = encrypt_code(settings.secret_key, code)
    db.add(user)
    db.commit()
    return {"login_code": code}


class CredentialsIn(BaseModel):
    username: str = Field(max_length=60)
    password: str = Field(max_length=PASSWORD_MAX)
    # Required to change an existing password (a stolen device token alone cannot take over the account).
    current_password: str | None = Field(None, max_length=PASSWORD_MAX)


@router.post("/credentials", dependencies=[Depends(rate_limit_auth)])
def set_credentials(body: CredentialsIn, ud=Depends(current_device), db: Session = Depends(get_db)):
    user, _ = ud
    if user.password_hash is not None and not verify_password(body.current_password or "", user.password_hash):
        raise HTTPException(403, "Current password is wrong")
    username = check_credentials(db, body.username, body.password, user_id=user.id)
    user.username = username
    user.password_hash = hash_password(body.password)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "That username is taken")
    return {"username": username, "has_password": True}


@router.delete("/devices/{device_id}", status_code=204)
def delete_device(device_id: int, ud=Depends(current_device), db: Session = Depends(get_db)):
    user, _ = ud
    n = db.query(Device).filter(Device.id == device_id, Device.user_id == user.id).delete()
    if not n:
        raise HTTPException(404, "Device not found")
    db.commit()
    return Response(status_code=204)


# ---- invites from the app (admins only) ----------------------------------------------------------------------


def current_admin(ud=Depends(current_device)):
    user, dev = ud
    if not user.is_admin:
        raise HTTPException(403, "Only admins can do that")
    return user, dev


class MyInvitesIn(BaseModel):
    count: int = Field(1, ge=1, le=10)
    note: str | None = Field(None, max_length=200)
    expires_days: int = Field(30, ge=1, le=365)


@router.post("/invites")
def create_my_invites(body: MyInvitesIn, ud=Depends(current_admin), db: Session = Depends(get_db),
                      settings: Settings = Depends(get_settings)):
    user, _ = ud
    note = (body.note or "").strip() or None
    codes = create_invites(db, settings.secret_key, body.count, note, body.expires_days, created_by=user.id)
    return {"codes": codes, "invites": list_invites(db, user.id)}


@router.get("/invites")
def my_invites(ud=Depends(current_admin), db: Session = Depends(get_db)):
    user, _ = ud
    return {"invites": list_invites(db, user.id)}


# ---- accounts (admins only) ----------------------------------------------------------------------------------


@router.get("/admin/users")
def admin_users(ud=Depends(current_admin), db: Session = Depends(get_db)):
    user, _ = ud
    return {"users": [dict(u, me=u["id"] == user.id) for u in list_users(db)]}


@router.delete("/admin/users/{user_id}", status_code=204)
def admin_delete_user(user_id: int, ud=Depends(current_admin), db: Session = Depends(get_db)):
    user, _ = ud
    if user_id == user.id:
        raise HTTPException(400, "You can't delete your own account here")
    if not delete_user(db, user_id):
        raise HTTPException(404, "User not found")
    return Response(status_code=204)
