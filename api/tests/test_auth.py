from tests.conftest import new_invites


def test_health(client):
    assert client.get("/api/health").json()["ok"] is True


def test_redeem_happy_path(client, invite):
    r = client.post("/api/auth/redeem", json={"invite_code": invite(), "name": "  Marco  ", "device_name": "Phone"})
    assert r.status_code == 200
    j = r.json()
    assert j["user"]["name"] == "Marco" and len(j["token"]) >= 40 and len(j["login_code"]) == 19
    me = client.get("/api/me", headers={"Authorization": f"Bearer {j['token']}"}).json()
    assert me["login_code"] == j["login_code"]
    assert me["devices"][0]["name"] == "Phone" and me["devices"][0]["current"] is True


def test_redeem_code_variants(client):
    code = new_invites(client)[0]
    sloppy = code.lower().replace("-", " ")
    assert client.post("/api/auth/redeem", json={"invite_code": sloppy, "name": "A"}).status_code == 200


def test_redeem_reused_410(client, invite):
    code = invite()
    assert client.post("/api/auth/redeem", json={"invite_code": code, "name": "A"}).status_code == 200
    assert client.post("/api/auth/redeem", json={"invite_code": code, "name": "B"}).status_code == 410


def test_redeem_expired_410(client):
    from app.models import Invite, utcnow

    code = new_invites(client)[0]
    with client.app.state.sessionmaker() as db:
        inv = db.query(Invite).one()
        inv.expires_at = utcnow().replace(year=2020)
        db.commit()
    assert client.post("/api/auth/redeem", json={"invite_code": code, "name": "A"}).status_code == 410


def test_redeem_unknown_and_malformed(client):
    assert client.post("/api/auth/redeem", json={"invite_code": "PR-AAAA-BBBB", "name": "A"}).status_code == 404
    assert client.post("/api/auth/redeem", json={"invite_code": "nope", "name": "A"}).status_code == 400


def test_name_validation(client, invite):
    for bad in ["", "   ", "x" * 41]:
        r = client.post("/api/auth/redeem", json={"invite_code": invite(), "name": bad})
        assert r.status_code == 400, bad
    assert client.post("/api/auth/redeem", json={"invite_code": invite(), "name": "x" * 40}).status_code == 200


def test_login_variants_and_wrong_code(client, signup):
    code, _ = signup("Ada")
    for variant in [code, code.lower(), code.replace("-", ""), code.replace("-", " ").lower()]:
        r = client.post("/api/auth/login", json={"login_code": variant, "device_name": "Tablet"})
        assert r.status_code == 200 and r.json()["user"]["name"] == "Ada"
    assert client.post("/api/auth/login", json={"login_code": "AAAA-AAAA-AAAA-AAAA"}).status_code == 401
    assert client.post("/api/auth/login", json={"login_code": "garbage"}).status_code == 401


def test_crockford_aliases_in_login(client, signup):
    code, _ = signup()
    assert client.post("/api/auth/login", json={"login_code": code.replace("0", "O").replace("1", "l")}).status_code == 200


def test_rate_limit(client):
    codes = [client.post("/api/auth/login", json={"login_code": "AAAA-AAAA-AAAA-AAAA"}).status_code for _ in range(12)]
    assert codes[:10] == [401] * 10 and codes[10:] == [429, 429]


def test_xff_only_with_trust_proxy(make_client):
    c = make_client()
    for i in range(10):
        c.post("/api/auth/login", json={"login_code": "x"}, headers={"X-Forwarded-For": f"1.1.1.{i}"})
    assert c.post("/api/auth/login", json={"login_code": "x"}, headers={"X-Forwarded-For": "9.9.9.9"}).status_code == 429
    c2 = make_client(trust_proxy=True)
    for i in range(10):
        c2.post("/api/auth/login", json={"login_code": "x"}, headers={"X-Forwarded-For": "2.2.2.2"})
    assert c2.post("/api/auth/login", json={"login_code": "x"}, headers={"X-Forwarded-For": "9.9.9.9"}).status_code == 401


def test_logout_revokes_token(client, signup):
    _, h = signup()
    assert client.get("/api/me", headers=h).status_code == 200
    assert client.post("/api/auth/logout", headers=h).status_code == 204
    assert client.get("/api/me", headers=h).status_code == 401


def test_missing_and_bad_token(client):
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers={"Authorization": "Bearer nope"}).status_code == 401
    assert client.get("/api/me", headers={"Authorization": "Basic abc"}).status_code == 401


def test_rotate_invalidates_old_code(client, signup):
    old, h = signup()
    new = client.post("/api/me/login-code/rotate", headers=h).json()["login_code"]
    assert new != old
    assert client.get("/api/me", headers=h).json()["login_code"] == new
    assert client.post("/api/auth/login", json={"login_code": old}).status_code == 401
    assert client.post("/api/auth/login", json={"login_code": new}).status_code == 200
    assert client.get("/api/me", headers=h).status_code == 200  # tokens stay valid


def test_device_delete(client, signup):
    code, h1 = signup(device="One")
    tok2 = client.post("/api/auth/login", json={"login_code": code, "device_name": "Two"}).json()["token"]
    h2 = {"Authorization": f"Bearer {tok2}"}
    devs = client.get("/api/me", headers=h1).json()["devices"]
    assert [d["current"] for d in devs] == [True, False]
    other = devs[1]["id"]
    assert client.delete(f"/api/me/devices/{other}", headers=h1).status_code == 204
    assert client.get("/api/me", headers=h2).status_code == 401
    assert client.delete(f"/api/me/devices/{other}", headers=h1).status_code == 404


def test_cannot_delete_other_users_device(client, signup):
    _, h1 = signup("A")
    _, h2 = signup("B")
    dev_b = client.get("/api/me", headers=h2).json()["devices"][0]["id"]
    assert client.delete(f"/api/me/devices/{dev_b}", headers=h1).status_code == 404
    assert client.get("/api/me", headers=h2).status_code == 200


def test_last_seen_throttled(client, signup):
    from app.models import Device, utcnow
    from datetime import timedelta

    _, h = signup()
    with client.app.state.sessionmaker() as db:
        d = db.query(Device).one()
        d.last_seen_at = utcnow() - timedelta(seconds=30)
        before = d.last_seen_at
        db.commit()
    client.get("/api/me", headers=h)
    with client.app.state.sessionmaker() as db:
        assert db.query(Device).one().last_seen_at == before
        d = db.query(Device).one()
        d.last_seen_at = utcnow() - timedelta(minutes=5)
        old = d.last_seen_at
        db.commit()
    client.get("/api/me", headers=h)
    with client.app.state.sessionmaker() as db:
        assert db.query(Device).one().last_seen_at > old


def test_cors(client):
    r = client.options("/api/me", headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET",
                                           "Access-Control-Request-Headers": "authorization"})
    assert r.headers["access-control-allow-origin"] == "http://localhost:5173"
    r = client.options("/api/me", headers={"Origin": "http://evil.test", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in r.headers


def test_admin(make_client):
    off = make_client()
    assert off.post("/api/admin/invites", json={"count": 1}, headers={"X-Admin-Token": "x"}).status_code == 404
    assert off.get("/api/admin/users").status_code == 404
    c = make_client(admin_token="adm")
    assert c.post("/api/admin/invites", json={"count": 2}).status_code == 401
    assert c.post("/api/admin/invites", json={"count": 2}, headers={"X-Admin-Token": "bad"}).status_code == 401
    r = c.post("/api/admin/invites", json={"count": 2, "note": "Marco"}, headers={"X-Admin-Token": "adm"})
    assert r.status_code == 200 and len(r.json()["codes"]) == 2
    assert c.post("/api/admin/invites", json={"count": 0}, headers={"X-Admin-Token": "adm"}).status_code == 400
    assert c.post("/api/admin/invites", json={"count": 51}, headers={"X-Admin-Token": "adm"}).status_code == 400
    code = r.json()["codes"][0]
    assert c.post("/api/auth/redeem", json={"invite_code": code, "name": "Marco"}).status_code == 200
    users = c.get("/api/admin/users", headers={"X-Admin-Token": "adm"}).json()
    assert users[0]["name"] == "Marco" and users[0]["devices"] == 1 and users[0]["records"] == 0


def test_production_requires_secret(monkeypatch):
    import pytest
    from app.config import Settings

    monkeypatch.setenv("ENV", "production")
    monkeypatch.delenv("SECRET_KEY", raising=False)
    with pytest.raises(RuntimeError):
        Settings.from_env()
    monkeypatch.setenv("SECRET_KEY", "k")
    assert Settings.from_env().secret_key == "k"


def test_db_url_normalised():
    from app.config import normalize_db_url

    assert normalize_db_url("postgres://u:p@h/db?sslmode=require") == "postgresql+psycopg://u:p@h/db?sslmode=require"
    assert normalize_db_url("postgresql://u@h/db") == "postgresql+psycopg://u@h/db"
    assert normalize_db_url("sqlite:///x.db") == "sqlite:///x.db"
