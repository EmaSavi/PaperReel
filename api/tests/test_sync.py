import json
from datetime import datetime, timedelta, timezone


def ts(delta_s=0):
    return (datetime.now(timezone.utc) + timedelta(seconds=delta_s)).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def ch(kind="saved", key="10.1/x", data=None, updated_at=None, deleted=False):
    return {"kind": kind, "key": key, "data": data if data is not None else {"v": 1},
            "updated_at": updated_at or ts(-60), "deleted": deleted}


def sync(client, h, changes=(), cursor=0):
    r = client.post("/api/sync", json={"cursor": cursor, "changes": list(changes)}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def by_key(resp):
    return {(c["kind"], c["key"]): c for c in resp["changes"]}


def test_requires_auth(client):
    assert client.post("/api/sync", json={"cursor": 0, "changes": []}).status_code == 401


def test_push_pull_roundtrip(client, signup):
    _, h = signup()
    t = ts(-30)
    r = sync(client, h, [ch("saved", "10.1/a", {"paper": {"doi": "10.1/a"}, "saved_at": t}, t),
                         ch("settings", "settings", {"hide_seen": False}, t)])
    assert len(r["changes"]) == 2 and r["has_more"] is False and r["cursor"] == 2
    again = sync(client, h, cursor=0)
    k = by_key(again)
    assert k[("saved", "10.1/a")]["data"]["paper"]["doi"] == "10.1/a"
    assert k[("saved", "10.1/a")]["updated_at"] == t and k[("saved", "10.1/a")]["deleted"] is False
    assert "server_time" in again
    # nothing new after cursor
    assert sync(client, h, cursor=again["cursor"])["changes"] == []


def test_lww(client, signup):
    _, h = signup()
    base = ts(-600)
    sync(client, h, [ch(data={"v": "stored"}, updated_at=base)])
    older = sync(client, h, [ch(data={"v": "older"}, updated_at=ts(-1200))], cursor=1)
    assert older["changes"] == []  # ignored: no new seq
    tie = sync(client, h, [ch(data={"v": "tie"}, updated_at=base)], cursor=1)
    assert tie["changes"] == []
    assert by_key(sync(client, h))[("saved", "10.1/x")]["data"] == {"v": "stored"}
    newer = sync(client, h, [ch(data={"v": "newer"}, updated_at=ts(-300))], cursor=1)
    assert newer["changes"][0]["data"] == {"v": "newer"}


def test_future_clamp(client, signup):
    _, h = signup()
    r = sync(client, h, [ch(updated_at=ts(3600))])
    got = datetime.fromisoformat(r["changes"][0]["updated_at"].replace("Z", "+00:00"))
    assert got <= datetime.now(timezone.utc) + timedelta(seconds=5)
    # within 5 minutes is kept as is
    t = ts(120)
    r = sync(client, h, [ch(key="10.1/y", updated_at=t)], cursor=r["cursor"])
    assert r["changes"][0]["updated_at"] == t


def test_tombstones_propagate(client, signup):
    code, h1 = signup()
    h2 = {"Authorization": "Bearer " + client.post("/api/auth/login", json={"login_code": code}).json()["token"]}
    sync(client, h1, [ch(updated_at=ts(-100))])
    cur = sync(client, h2)["cursor"]
    sync(client, h1, [ch(data={}, updated_at=ts(-50), deleted=True)])
    r = sync(client, h2, cursor=cur)
    assert len(r["changes"]) == 1 and r["changes"][0]["deleted"] is True


def test_paging_has_more(client, signup):
    _, h = signup()
    for start in (0, 2000):
        sync(client, h, [ch(key=f"10.1/{i}", data={}) for i in range(start, start + 2000)])
    sync(client, h, [ch(key="10.1/last", data={})])
    r1 = sync(client, h, cursor=0)
    assert len(r1["changes"]) == 2000 and r1["has_more"] is True
    r2 = sync(client, h, cursor=r1["cursor"])
    assert len(r2["changes"]) == 2000 and r2["has_more"] is True
    r3 = sync(client, h, cursor=r2["cursor"])
    assert len(r3["changes"]) == 1 and r3["has_more"] is False
    keys = {c["key"] for r in (r1, r2, r3) for c in r["changes"]}
    assert len(keys) == 4001


def test_two_devices_converge(client, signup):
    code, h1 = signup()
    h2 = {"Authorization": "Bearer " + client.post("/api/auth/login", json={"login_code": code}).json()["token"]}
    c1 = c2 = 0
    r = sync(client, h1, [ch("saved", "a", {"n": 1}, ts(-100)), ch("dismissed", "d", {"ts": ts(-100)}, ts(-100))], c1)
    c1 = r["cursor"]
    r = sync(client, h2, [ch("saved", "b", {"n": 2}, ts(-90)), ch("saved", "a", {"n": 9}, ts(-80))], c2)
    c2 = r["cursor"]
    s1 = by_key(sync(client, h1, cursor=0))
    s2 = by_key(sync(client, h2, cursor=0))
    assert s1 == s2
    assert s1[("saved", "a")]["data"] == {"n": 9} and ("saved", "b") in s1 and ("dismissed", "d") in s1


def test_users_isolated(client, signup):
    _, ha = signup("A")
    _, hb = signup("B")
    sync(client, ha, [ch(key="secret")])
    assert sync(client, hb)["changes"] == []
    sync(client, hb, [ch(key="secret", data={"v": "b"}, updated_at=ts(-10))])
    assert by_key(sync(client, ha))[("saved", "secret")]["data"] == {"v": 1}


def test_seen_reset_at(client, signup):
    _, h = signup()
    old, newer = ts(-3600), ts(-60)
    sync(client, h, [ch("seen", "old", {"ts": old}, old), ch("seen", "new", {"ts": newer}, newer)])
    r = sync(client, h, [ch("meta", "seen_reset_at", {"at": ts(-1800)}, ts(-1800))])
    k = by_key(sync(client, h))
    assert k[("seen", "old")]["deleted"] is True
    assert k[("seen", "new")]["deleted"] is False
    # the deletion reaches other devices via the cursor
    assert any(c["key"] == "old" and c["deleted"] for c in r["changes"] + sync(client, h)["changes"])
    # a stale seen record pushed afterwards is swept too
    sync(client, h, [ch("seen", "late", {"ts": ts(-3000)}, ts(-100))])
    assert by_key(sync(client, h))[("seen", "late")]["deleted"] is True


def test_validation_and_limits(client, signup):
    _, h = signup()
    p = lambda body: client.post("/api/sync", json=body, headers=h)
    assert p({"cursor": 0, "changes": [ch(kind="bogus")]}).status_code == 400
    assert p({"cursor": 0, "changes": [ch(kind="active", key="other")]}).status_code == 400
    assert p({"cursor": 0, "changes": [ch(updated_at="yesterday")]}).status_code == 400
    assert p({"cursor": -1, "changes": []}).status_code == 400
    assert p({"cursor": 0, "changes": [{"kind": "saved"}]}).status_code == 400
    assert p({"cursor": 0, "changes": [ch(key="")]}).status_code == 400
    big = ch(data={"blob": "x" * 70_000})
    assert p({"cursor": 0, "changes": [big]}).status_code == 400
    assert p({"cursor": 0, "changes": [ch(data={"blob": "x" * 60_000})]}).status_code == 200
    many = [ch(key=str(i), data={}) for i in range(2001)]
    assert p({"cursor": 0, "changes": many}).status_code == 400
    raw = json.dumps({"cursor": 0, "changes": [ch(key=str(i), data={"b": "x" * 60_000}) for i in range(100)]})
    assert len(raw) > 5 * 1024 * 1024
    assert client.post("/api/sync", content=raw, headers={**h, "Content-Type": "application/json"}).status_code == 413
    assert client.post("/api/sync", content="not json", headers={**h, "Content-Type": "application/json"}).status_code == 400


def test_seq_is_monotonic_across_users(client, signup):
    _, ha = signup("A")
    _, hb = signup("B")
    sync(client, ha, [ch(key="1")])
    sync(client, hb, [ch(key="2")])
    r = sync(client, ha, [ch(key="3")])
    seqs = []
    with client.app.state.sessionmaker() as db:
        from app.models import Record

        seqs = [x.seq for x in db.query(Record).order_by(Record.seq)]
    assert seqs == sorted(set(seqs)) and len(seqs) == 3
