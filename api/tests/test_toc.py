import httpx

from tests.conftest import mock_transport

OL = "10.1021/acs.orglett.6c04321"
BASE = "https://acs.silverchair-cdn.com/acs/content_public/journal/orlef7/pap/10.1021_acs.orglett.6c04321/1/ol6c04321_"
LISTING = ("<ListBucketResult><Key>PMC123.1/sc-f1.jpg</Key><Key>PMC123.1/sc-ga.webp</Key>"
           "<Key>PMC123.2/sc-ga.webp</Key></ListBucketResult>")


def acs_handler(existing, calls):
    def h(req: httpx.Request):
        calls.append(str(req.url))
        return httpx.Response(206 if str(req.url) in existing else 403)
    return h


def test_acs_highest_numbered_image(make_client):
    calls = []
    existing = {f"{BASE}0001.png", f"{BASE}0002.svg", f"{BASE}0003.png", f"{BASE}0004.svg", f"{BASE}0005.svg"}
    c = make_client(mock_transport(acs_handler(existing, calls)))
    r = c.get("/api/toc", params={"doi": OL, "journal": "orglett"})
    assert r.status_code == 200 and r.json() == {"url": f"{BASE}0005.svg"}
    assert all("silverchair-cdn" in u for u in calls)
    n = len(calls)
    assert c.get("/api/toc", params={"doi": OL, "journal": "orglett"}).json()["url"] == f"{BASE}0005.svg"
    assert len(calls) == n  # cached


def test_pmc_for_other_publishers(make_client):
    calls = []

    def h(req: httpx.Request):
        calls.append(req.url.host)
        if req.url.host == "pmc.ncbi.nlm.nih.gov":
            return httpx.Response(200, json={"records": [{"doi": "10.1039/d6sc01234a", "pmcid": "PMC123"}]})
        if req.url.host == "pmc-oa-opendata.s3.amazonaws.com":
            return httpx.Response(200, text=LISTING)
        return httpx.Response(404)

    c = make_client(mock_transport(h))
    r = c.get("/api/toc", params={"doi": "10.1039/D6SC01234A", "journal": "chemsci"})
    assert r.json() == {"url": "https://pmc-oa-opendata.s3.amazonaws.com/PMC123.2/sc-ga.webp"}
    assert "acs.silverchair-cdn.com" not in calls


def test_not_found_and_transient(make_client):
    c = make_client(mock_transport(lambda req: httpx.Response(200, json={"records": [{"doi": "x"}]})))
    assert c.get("/api/toc", params={"doi": "10.1039/d6cc01234a"}).json() == {"url": None}
    c2 = make_client(mock_transport(lambda req: httpx.Response(503)))
    r = c2.get("/api/toc", params={"doi": "10.1039/d6cc09999a"})
    assert r.json() == {"url": None} and r.headers["cache-control"] == "no-store"


def test_rejects_bad_doi(client):
    assert client.get("/api/toc", params={"doi": "https://evil.example.com/x"}).status_code == 400


def test_joc_check_character(make_client):
    calls = []
    jb = "https://acs.silverchair-cdn.com/acs/content_public/journal/joceah/pap/10.1021_acs.joc.6c01992/1/jo-2026-01992b_"
    c = make_client(mock_transport(acs_handler({f"{jb}0001.png", f"{jb}0002.svg"}, calls)))
    r = c.get("/api/toc", params={"doi": "10.1021/acs.joc.6c01992", "journal": "joc"})
    assert r.json() == {"url": f"{jb}0002.svg"}


def test_cell_graphical_abstract_from_pii(make_client):
    ga = "https://ars.els-cdn.com/content/image/1-s2.0-S2451929426004316-ga1.jpg"

    def h(req: httpx.Request):
        if req.url.host == "api.crossref.org":
            return httpx.Response(200, json={"message": {"alternative-id": ["S2451929426004316"]}})
        return httpx.Response(206 if str(req.url) == ga else 404)

    c = make_client(mock_transport(h))
    assert c.get("/api/toc", params={"doi": "10.1016/j.chempr.2026.103365", "journal": "chem"}).json() == {"url": ga}


def test_bluesky_post_index():
    from app.routes.toc import _post_index

    img = "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/bafy"
    feed = [{"post": {
        "record": {"text": "Hot article https://doi.org/10.1039/d6qo…", "facets": [
            {"features": [{"uri": "https://pubs.rsc.org/qo/article/doi/10.1039/d6qo01524g/1390000/Enantioselective"}]}]},
        "embed": {"images": [{"fullsize": img}]}}},
        {"post": {"record": {"text": "no image 10.1039/d6qo09999a"}, "embed": {}}},
        {"post": {"record": {"text": "Two papers: 10.1039/d6qo01111a and 10.1039/d6qo02222b"}, "embed": {"images": [{"fullsize": img}]}}}]
    idx = _post_index(feed)
    assert idx["10.1039/d6qo01524g"] == img and "10.1039/d6qo09999a" not in idx
    assert "10.1039/d6qo01111a" not in idx and "10.1039/d6qo02222b" not in idx
