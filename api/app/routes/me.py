from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..admin import create_invites, list_invites
from ..config import Settings
from ..deps import current_device, get_db, get_settings
from ..models import Device, iso
from ..security import decrypt_code, encrypt_code, hash_value, new_login_code

router = APIRouter(prefix="/api/me")


@router.get("")
def me(ud=Depends(current_device), db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    user, dev = ud
    devices = db.query(Device).filter(Device.user_id == user.id).order_by(Device.id).all()
    return {
        "user": {"id": user.id, "name": user.name, "created_at": iso(user.created_at), "is_admin": bool(user.is_admin)},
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
        raise HTTPException(403, "Only admins can create invites")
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
