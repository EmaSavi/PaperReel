"""Admin users: promotion with the admin token, in-app invites, and the column migration."""
from sqlalchemy import create_engine, inspect, text

from app.db import init_db
from tests.conftest import new_invites

ADMIN = {"X-Admin-Token": "admin-secret"}


def redeem(client, code, name):
    r = client.post("/api/auth/redeem", json={"invite_code": code, "name": name})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def test_promote_by_invite_code_then_create_invites(make_client):
    client = make_client(admin_token="admin-secret")
    code = new_invites(client)[0]
    me = redeem(client, code, "EmaSavi")

    assert client.get("/api/me", headers=me).json()["user"]["is_admin"] is False
    assert client.post("/api/me/invites", headers=me, json={"count": 1}).status_code == 403

    # lower case, no dashes: the same normalisation as redeem
    r = client.post("/api/admin/admins", headers=ADMIN, json={"invite_code": code.lower().replace("-", " ")})
    assert r.status_code == 200, r.text
    assert r.json() == {"id": 1, "name": "EmaSavi", "is_admin": True}
    assert client.get("/api/me", headers=me).json()["user"]["is_admin"] is True

    r = client.post("/api/me/invites", headers=me, json={"count": 2, "note": "  Marco  "})
    assert r.status_code == 200, r.text
    codes = r.json()["codes"]
    assert len(codes) == 2 and all(c.startswith("PR-") for c in codes)
    assert [i["note"] for i in r.json()["invites"]] == ["Marco", "Marco"]
    assert {i["status"] for i in r.json()["invites"]} == {"open"}

    # a friend redeems one: the list shows who
    redeem(client, codes[0], "Marco")
    inv = client.get("/api/me/invites", headers=me).json()["invites"]
    used = [i for i in inv if i["status"] == "used"]
    assert len(used) == 1 and used[0]["used_by"] == "Marco"

    # the friend is not an admin
    friend = redeem(client, codes[1], "Lia")
    assert client.get("/api/me/invites", headers=friend).status_code == 403


def test_promote_errors_and_demote(make_client):
    client = make_client(admin_token="admin-secret")
    code = new_invites(client)[0]
    me = redeem(client, code, "Ada")
    assert client.post("/api/admin/admins", json={"user_id": 1}).status_code == 401  # no admin token
    assert client.post("/api/admin/admins", headers=ADMIN, json={}).status_code == 400
    assert client.post("/api/admin/admins", headers=ADMIN, json={"invite_code": "PR-AAAA-BBBB"}).status_code == 404
    unused = new_invites(client)[0]
    assert client.post("/api/admin/admins", headers=ADMIN, json={"invite_code": unused}).status_code == 404
    assert client.post("/api/admin/admins", headers=ADMIN, json={"user_id": 1}).json()["is_admin"] is True
    assert client.post("/api/me/invites", headers=me, json={"count": 11}).status_code == 400
    assert client.post("/api/admin/admins", headers=ADMIN, json={"user_id": 1, "admin": False}).json()["is_admin"] is False
    assert client.get("/api/me/invites", headers=me).status_code == 403
    users = client.get("/api/admin/users", headers=ADMIN).json()
    assert users[0]["is_admin"] is False


def test_migration_adds_columns_to_an_old_database(tmp_path):
    url = f"sqlite:///{(tmp_path / 'old.db').as_posix()}"
    eng = create_engine(url)
    with eng.begin() as c:  # schema as deployed before the admin feature
        c.execute(text("CREATE TABLE users (id INTEGER PRIMARY KEY, name VARCHAR(40), created_at DATETIME, "
                       "login_code_hash VARCHAR(64), login_code_enc TEXT)"))
        c.execute(text("CREATE TABLE invites (id INTEGER PRIMARY KEY, code_hash VARCHAR(64), note VARCHAR(200), "
                       "created_at DATETIME, expires_at DATETIME, used_at DATETIME, used_by INTEGER)"))
        c.execute(text("INSERT INTO users VALUES (1, 'Old', '2026-01-01', 'h', 'e')"))
    init_db(eng)
    init_db(eng)  # idempotent
    insp = inspect(eng)
    assert "is_admin" in {c["name"] for c in insp.get_columns("users")}
    assert "created_by" in {c["name"] for c in insp.get_columns("invites")}
    with eng.connect() as c:
        assert c.execute(text("SELECT is_admin FROM users WHERE id = 1")).scalar() in (0, False)
