from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..admin import create_invites, delete_user, find_user, list_users
from ..config import Settings
from ..deps import get_db, get_settings, require_admin

router = APIRouter(prefix="/api/admin", dependencies=[Depends(require_admin)])


class InvitesIn(BaseModel):
    count: int = Field(1, ge=1, le=50)
    note: str | None = Field(None, max_length=200)
    expires_days: int = Field(30, ge=1, le=365)


@router.post("/invites")
def invites(body: InvitesIn, db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    return {"codes": create_invites(db, settings.secret_key, body.count, body.note, body.expires_days)}


@router.get("/users")
def users(db: Session = Depends(get_db)):
    return list_users(db)


@router.delete("/users/{user_id}", status_code=204)
def remove_user(user_id: int, db: Session = Depends(get_db)):
    if not delete_user(db, user_id):
        raise HTTPException(404, "User not found")
    return Response(status_code=204)


class AdminIn(BaseModel):
    """Pick the user by the invite code they redeemed, or by id (see GET /api/admin/users)."""
    invite_code: str | None = Field(None, max_length=40)
    user_id: int | None = None
    admin: bool = True


@router.post("/admins")
def set_admin(body: AdminIn, db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    if body.invite_code is None and body.user_id is None:
        raise HTTPException(400, "Give invite_code or user_id")
    user = find_user(db, settings.secret_key, body.invite_code, body.user_id)
    if user is None:
        raise HTTPException(404, "No user found for that invite code or id")
    user.is_admin = body.admin
    db.commit()
    return {"id": user.id, "name": user.name, "is_admin": user.is_admin}
