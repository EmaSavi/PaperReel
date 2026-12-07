"""Admin helpers + CLI: `python -m app.admin invite --count 5 --note X`, `python -m app.admin users`."""
from __future__ import annotations

import argparse
import sys
from datetime import timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from .models import Device, Invite, Record, User, iso, utcnow
from .security import hash_value, new_invite_code


def create_invites(db: Session, secret: str, count: int, note: str | None = None, expires_days: int = 30) -> list[str]:
    codes: list[str] = []
    expires = utcnow() + timedelta(days=expires_days)
    for _ in range(count):
        code = new_invite_code()
        norm = code.replace("-", "")[2:]
        db.add(Invite(code_hash=hash_value(secret, "invite", norm), note=note, expires_at=expires))
        codes.append(code)
    db.commit()
    return codes


def list_users(db: Session) -> list[dict]:
    out = []
    for u in db.query(User).order_by(User.id):
        devs = db.query(func.count(Device.id), func.max(Device.last_seen_at)).filter(Device.user_id == u.id).one()
        recs = db.query(func.count(Record.key)).filter(Record.user_id == u.id, Record.deleted.is_(False)).scalar()
        out.append(
            {"id": u.id, "name": u.name, "created_at": iso(u.created_at), "devices": devs[0],
             "last_seen_at": iso(devs[1]), "records": recs}
        )
    return out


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
