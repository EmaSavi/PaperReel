"""Username + password login, setting credentials on old accounts, and admin account management."""
from tests.conftest import new_invites

ADMIN = {"X-Admin-Token": "admin-secret"}


def bearer(r):
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def test_signup_with_username_and_password_then_login(client):
    code = new_invites(client)[0]
    r = client.post("/api/auth/redeem", json={"invite_code": code, "username": "  Ema.Savi ", "password": "correct horse"})
    h = bearer(r)
    assert r.json()["user"]["username"] == "ema.savi"
    assert r.json()["user"]["name"] == "ema.savi"  # name defaults to the username
    assert len(r.json()["login_code"]) == 19  # still given: the recovery code
    me = client.get("/api/me", headers=h).json()["user"]
    assert me["has_password"] is True and me["username"] == "ema.savi"

    ok = client.post("/api/auth/password", json={"username": "EMA.SAVI", "password": "correct horse", "device_name": "Phone"})
    assert bearer(ok) and ok.json()["user"]["id"] == me["id"]
    assert client.post("/api/auth/password", json={"username": "ema.savi", "password": "wrong horse"}).status_code == 401
    assert client.post("/api/auth/password", json={"username": "nobody", "password": "correct horse"}).status_code == 401
    assert client.post("/api/auth/password", json={"username": "!", "password": "x"}).status_code == 401


def test_signup_validation(client):
    code = new_invites(client)[0]
    bad = [
        {"username": "ab", "password": "longenough"},  # too short
        {"username": "has space", "password": "longenough"},
        {"username": "okname", "password": "short"},
        {"username": "okname"},  # password missing
        {},  # neither a name nor a username
    ]
    for extra in bad:
        r = client.post("/api/auth/redeem", json={"invite_code": code, **extra})
        assert r.status_code == 400, (extra, r.text)
    # the failed attempts did not use up the invite
    bearer(client.post("/api/auth/redeem", json={"invite_code": code, "name": "Ada", "username": "ada", "password": "longenough"}))
    other = new_invites(client)[0]
    r = client.post("/api/auth/redeem", json={"invite_code": other, "username": "ADA", "password": "longenough"})
    assert r.status_code == 409
    # still usable with a free username
    bearer(client.post("/api/auth/redeem", json={"invite_code": other, "username": "ada2", "password": "longenough"}))


def test_old_account_sets_then_changes_password(client, signup):
    login_code, h = signup("Old")  # old style: name only
    assert client.get("/api/me", headers=h).json()["user"]["has_password"] is False
    r = client.post("/api/me/credentials", headers=h, json={"username": "old", "password": "first-password"})
    assert r.status_code == 200, r.text
    assert client.get("/api/me", headers=h).json()["user"]["has_password"] is True
    bearer(client.post("/api/auth/password", json={"username": "old", "password": "first-password"}))

    # changing it needs the current password
    r = client.post("/api/me/credentials", headers=h, json={"username": "old", "password": "second-password"})
    assert r.status_code == 403
    r = client.post("/api/me/credentials", headers=h,
                    json={"username": "old.one", "password": "second-password", "current_password": "first-password"})
    assert r.status_code == 200, r.text
    assert client.post("/api/auth/password", json={"username": "old", "password": "second-password"}).status_code == 401
    bearer(client.post("/api/auth/password", json={"username": "old.one", "password": "second-password"}))
    # the recovery code still works
    bearer(client.post("/api/auth/login", json={"login_code": login_code}))

    # someone else cannot take that username
    _, h2 = signup("Other")
    assert client.post("/api/me/credentials", headers=h2, json={"username": "Old.One", "password": "whatever1"}).status_code == 409


def test_admin_lists_and_deletes_accounts(make_client):
    client = make_client(admin_token="admin-secret")
    code = new_invites(client)[0]
    admin = bearer(client.post("/api/auth/redeem", json={"invite_code": code, "username": "boss", "password": "longenough"}))
    client.post("/api/admin/admins", headers=ADMIN, json={"user_id": 1})
    inv = client.post("/api/me/invites", headers=admin, json={"count": 1, "note": "Marco"}).json()["codes"][0]
    marco = bearer(client.post("/api/auth/redeem", json={"invite_code": inv, "name": "Marco"}))
    r = client.post("/api/sync", headers=marco, json={"since": 0, "changes": [
        {"kind": "saved", "key": "10.1/x", "data": {"t": 1}, "updated_at": "2026-12-01T00:00:00Z"}]})
    assert r.status_code == 200, r.text

    assert client.get("/api/me/admin/users", headers=marco).status_code == 403
    users = client.get("/api/me/admin/users", headers=admin).json()["users"]
    assert [u["name"] for u in users] == ["boss", "Marco"]
    boss, m = users
    assert boss["me"] is True and boss["is_admin"] and boss["has_password"] and boss["invited_by"] is None
    assert m["me"] is False and m["has_password"] is False and m["username"] is None
    assert m["invited_by"] == "boss" and m["saved"] == 1 and m["devices"] == 1 and m["last_seen_at"]

    assert client.delete("/api/me/admin/users/1", headers=admin).status_code == 400  # not yourself
    assert client.delete(f"/api/me/admin/users/{m['id']}", headers=marco).status_code == 403
    assert client.delete(f"/api/me/admin/users/{m['id']}", headers=admin).status_code == 204
    assert client.get("/api/me", headers=marco).status_code == 401  # signed out everywhere
    assert [u["name"] for u in client.get("/api/me/admin/users", headers=admin).json()["users"]] == ["boss"]
    assert client.delete(f"/api/me/admin/users/{m['id']}", headers=admin).status_code == 404
    # the invite list still shows the invite as used
    assert client.get("/api/me/invites", headers=admin).json()["invites"][0]["status"] == "used"
    # and with the admin token
    assert client.delete("/api/admin/users/99", headers=ADMIN).status_code == 404


def test_migration_adds_password_columns(tmp_path):
    from sqlalchemy import create_engine, inspect, text

    from app.db import init_db
    eng = create_engine(f"sqlite:///{(tmp_path / 'old.db').as_posix()}")
    with eng.begin() as c:
        c.execute(text("CREATE TABLE users (id INTEGER PRIMARY KEY, name VARCHAR(40), created_at DATETIME, "
                       "login_code_hash VARCHAR(64), login_code_enc TEXT, is_admin BOOLEAN NOT NULL DEFAULT 0)"))
        c.execute(text("INSERT INTO users VALUES (1, 'Old', '2026-01-01', 'h', 'e', 0)"))
    init_db(eng)
    init_db(eng)
    cols = {c["name"] for c in inspect(eng).get_columns("users")}
    assert {"username", "password_hash"} <= cols
    assert any(i["name"] == "ix_users_username" for i in inspect(eng).get_indexes("users"))
