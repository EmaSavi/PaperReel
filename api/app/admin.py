"""Admin helpers + CLI: `python -m app.admin invite --count 5 --note X`, `python -m app.admin users`."""
from __future__ import annotations

import argparse
import sys
from datetime import timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from .models import Device, Invite, Record, User, iso, utcnow
from .security import hash_value, new_invite_code, normalize_invite


def create_invites(db: Session, secret: str, count: int, note: str | None = None, expires_days: int = 30,
                   created_by: int | None = None) -> list[str]:
    codes: list[str] = []
    expires = utcnow() + timedelta(days=expires_days)
    for _ in range(count):
        code = new_invite_code()
        norm = code.replace("-", "")[2:]
        db.add(Invite(code_hash=hash_value(secret, "invite", norm), note=note, expires_at=expires,
                      created_by=created_by))
        codes.append(code)
    db.commit()
    return codes


def list_users(db: Session) -> list[dict]:
    """Every account with its last access (latest device activity), devices, saved papers and who invited it."""
    users = db.query(User).order_by(User.id).all()
    names = {u.id: u.name for u in users}
    invited = {i.used_by: i.created_by for i in db.query(Invite).filter(Invite.used_by.isnot(None))}
    saved = dict(
        db.query(Record.user_id, func.count(Record.key))
        .filter(Record.kind == "saved", Record.deleted.is_(False)).group_by(Record.user_id).all()
    )
    records = dict(
        db.query(Record.user_id, func.count(Record.key)).filter(Record.deleted.is_(False)).group_by(Record.user_id).all()
    )
    devices: dict[int, list[Device]] = {}
    for d in db.query(Device).order_by(Device.last_seen_at.desc()):
        devices.setdefault(d.user_id, []).append(d)
    out = []
    for u in users:
        devs = devices.get(u.id, [])
        by = invited.get(u.id, "none")
        out.append({
            "id": u.id, "name": u.name, "username": u.username, "is_admin": bool(u.is_admin),
            "has_password": u.password_hash is not None, "created_at": iso(u.created_at),
            "last_seen_at": iso(devs[0].last_seen_at) if devs else None,
            "devices": len(devs),
            "device_list": [{"name": d.name, "last_seen_at": iso(d.last_seen_at)} for d in devs],
            "saved": saved.get(u.id, 0), "records": records.get(u.id, 0),
            # None: invited with the admin token; a name: invited from the app by that user.
            "invited_by": None if by in (None, "none") else names.get(by, "deleted account"),
        })
    return out


def delete_user(db: Session, user_id: int) -> bool:
    """Delete an account with its devices (signed out everywhere) and synced data. Invites it created stay valid."""
    user = db.get(User, user_id)
    if user is None:
        return False
    db.query(Record).filter(Record.user_id == user_id).delete()
    db.query(Device).filter(Device.user_id == user_id).delete()
    db.delete(user)
    db.commit()
    return True


def invite_status(inv: Invite, now=None) -> str:
    if inv.used_at is not None:
        return "used"
    return "expired" if inv.expires_at <= (now or utcnow()) else "open"


def list_invites(db: Session, created_by: int, limit: int = 50) -> list[dict]:
    """Invites a user created from the app, newest first. Codes are stored hashed, so they cannot be shown again."""
    now = utcnow()
    rows = db.query(Invite).filter(Invite.created_by == created_by).order_by(Invite.id.desc()).limit(limit).all()
    names = {u.id: u.name for u in db.query(User).filter(User.id.in_([r.used_by for r in rows if r.used_by]))}
    return [
        {"id": r.id, "note": r.note, "created_at": iso(r.created_at), "expires_at": iso(r.expires_at),
         "used_at": iso(r.used_at), "used_by": names.get(r.used_by) if r.used_by else None,
         "status": invite_status(r, now)}
        for r in rows
    ]


def find_user(db: Session, secret: str, invite_code: str | None = None, user_id: int | None = None) -> User | None:
    """The user with this id, or the one who redeemed this invite code."""
    if user_id is not None:
        return db.get(User, user_id)
    norm = normalize_invite(invite_code or "")
    if not norm:
        return None
    inv = db.query(Invite).filter(Invite.code_hash == hash_value(secret, "invite", norm)).one_or_none()
    return db.get(User, inv.used_by) if inv and inv.used_by else None


def main(argv: list[str] | None = None) -> int:
    from .config import Settings
    from .db import init_db, make_engine, make_sessionmaker

    p = argparse.ArgumentParser(prog="python -m app.admin")
    sub = p.add_subparsers(dest="cmd", required=True)
    inv = sub.add_parser("invite", help="create invite codes")
    inv.add_argument("--count", type=int, default=1)
    inv.add_argument("--note", default=None)
    inv.add_argument("--expires-days", type=int, default=30)
    sub.add_parser("users", help="list users")
    args = p.parse_args(argv)

    settings = Settings.from_env()
    engine = make_engine(settings.database_url)
    init_db(engine)
    with make_sessionmaker(engine)() as db:
        if args.cmd == "invite":
            if not 1 <= args.count <= 50:
                p.error("--count must be 1..50")
            for c in create_invites(db, settings.secret_key, args.count, args.note, args.expires_days):
                print(c)
        else:
            rows = list_users(db)
            if not rows:
                print("(no users)")
            for r in rows:
                print(f"{r['id']:>4}  {r['name']:<20} created {r['created_at']}  devices {r['devices']}  "
                      f"records {r['records']}  last seen {r['last_seen_at']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
