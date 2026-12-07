from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..admin import create_invites, list_users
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
