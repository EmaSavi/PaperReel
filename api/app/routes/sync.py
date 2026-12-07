from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from fastapi.concurrency import run_in_threadpool
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ValidationError
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..deps import current_device, get_db
from ..models import Counter, Record, clamp_future, utcnow

router = APIRouter(prefix="/api")

MAX_BODY = 5 * 1024 * 1024
MAX_CHANGES = 2000
MAX_RECORD = 64 * 1024
PAGE = 2000
KINDS = {"saved", "dismissed", "seen", "feed", "active", "settings", "meta"}
FIXED_KEYS = {"active": {"active"}, "settings": {"settings"}, "meta": {"seen_reset_at"}}


class Change(BaseModel):
    kind: str
    key: str
    data: dict[str, Any] = {}
    updated_at: str
    deleted: bool = False


class SyncIn(BaseModel):
    cursor: int = 0
    changes: list[Change] = []


def parse_ts(s: Any) -> datetime | None:
    """ISO 8601 -> naive UTC (None if unparseable)."""
    if not isinstance(s, str):
        return None
    try:
        dt = datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def fmt_ts(dt: datetime) -> str:
    return dt.isoformat(timespec="milliseconds") + "Z"


async def _read_body(request: Request) -> bytes:
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_BODY:
        raise HTTPException(413, "Request body larger than 5 MB")
    chunks, total = [], 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_BODY:
            raise HTTPException(413, "Request body larger than 5 MB")
        chunks.append(chunk)
    return b"".join(chunks)


def _validate(body: SyncIn) -> list[tuple[Change, datetime]]:
    if body.cursor < 0:
        raise HTTPException(400, "cursor must be >= 0")
    if len(body.changes) > MAX_CHANGES:
        raise HTTPException(400, f"At most {MAX_CHANGES} changes per request")
    out = []
    for i, c in enumerate(body.changes):
        if c.kind not in KINDS:
            raise HTTPException(400, f"changes[{i}]: unknown kind")
        if not 1 <= len(c.key) <= 300:
            raise HTTPException(400, f"changes[{i}]: key must be 1-300 characters")
        if c.kind in FIXED_KEYS and c.key not in FIXED_KEYS[c.kind]:
            raise HTTPException(400, f"changes[{i}]: invalid key for kind {c.kind}")
        ts = parse_ts(c.updated_at)
        if ts is None:
            raise HTTPException(400, f"changes[{i}]: invalid updated_at")
        if len(json.dumps(c.data, separators=(",", ":")).encode()) > MAX_RECORD:
            raise HTTPException(400, f"changes[{i}]: data larger than 64 KB")
        out.append((c, ts))
    return out


def _reserve_seq(db: Session, n: int) -> int:
    """Reserve n sequence numbers; returns the first. Holds the counter row lock until commit."""
    db.execute(update(Counter).where(Counter.id == 1).values(value=Counter.value + n))
    end = db.execute(select(Counter.value).where(Counter.id == 1)).scalar_one()
    return end - n + 1


def _apply(db: Session, user_id: int, items: list[tuple[Change, datetime]]) -> bool:
    now = utcnow()
    next_seq = _reserve_seq(db, len(items))
    touched_marks = False
    for c, ts in items:
        ts = clamp_future(ts, now)
        rec = db.get(Record, (user_id, c.kind, c.key))
        if rec is not None and not ts > rec.updated_at:
            continue  # older or tie: stored one wins
        if rec is None:
            rec = Record(user_id=user_id, kind=c.kind, key=c.key)
            db.add(rec)
        rec.data, rec.updated_at, rec.deleted, rec.seq = c.data, ts, c.deleted, next_seq
        next_seq += 1
        touched_marks = touched_marks or c.kind in ("seen", "meta")
        db.flush()
    if touched_marks:
        _sweep_seen(db, user_id, next_seq)
    return True


def _sweep_seen(db: Session, user_id: int, next_seq: int) -> None:
    """meta/seen_reset_at newer than a seen record's ts deletes that record (as a tombstone, so it propagates)."""
    meta = db.get(Record, (user_id, "meta", "seen_reset_at"))
    if meta is None or meta.deleted:
        return
    at = parse_ts((meta.data or {}).get("at"))
    if at is None:
        return
    seen = db.query(Record).filter(Record.user_id == user_id, Record.kind == "seen", Record.deleted.is_(False)).all()
    stale = [r for r in seen if (t := parse_ts((r.data or {}).get("ts"))) is not None and t < at]
    if not stale:
        return
    start = _reserve_seq(db, len(stale))
    for i, r in enumerate(stale):
        r.deleted, r.seq = True, start + i  # updated_at kept: re-pushing the same record is a tie and ignored


def _do_sync(db: Session, user_id: int, raw: bytes) -> dict:
    try:
        body = SyncIn.model_validate_json(raw)
    except ValidationError as e:
        raise HTTPException(400, "Invalid sync request: " + "; ".join(
            f"{'.'.join(str(p) for p in err['loc'])}: {err['msg']}" for err in e.errors()[:3])) from None
    items = _validate(body)
    if items:
        _apply(db, user_id, items)
        db.commit()
    rows = db.execute(
        select(Record).where(Record.user_id == user_id, Record.seq > body.cursor).order_by(Record.seq).limit(PAGE + 1)
    ).scalars().all()
    has_more = len(rows) > PAGE
    rows = rows[:PAGE]
    return {
        "cursor": rows[-1].seq if rows else body.cursor,
        "changes": [
            {"kind": r.kind, "key": r.key, "data": r.data, "updated_at": fmt_ts(r.updated_at), "deleted": r.deleted}
            for r in rows
        ],
        "has_more": has_more,
        "server_time": fmt_ts(utcnow()),
    }


@router.post("/sync")
async def sync(request: Request, ud=Depends(current_device), db: Session = Depends(get_db)):
    raw = await _read_body(request)
    return await run_in_threadpool(_do_sync, db, ud[0].id, raw)
