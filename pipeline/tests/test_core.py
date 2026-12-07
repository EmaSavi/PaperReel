import json

import httpx

from paperreels_pipeline import crossref, openalex, pagemeta, rss
from paperreels_pipeline.config import load_journals
from paperreels_pipeline.dois import doi_from_url, normalize_doi
from paperreels_pipeline.http import HttpClient, cache_key, redact_url
from paperreels_pipeline.imagecheck import hotlink_verdict, looks_like_image
from probe.recommend import distinct_image_items, recommend, recommend_abstract, recommend_hotlink, recommend_image


# ---------- DOI extraction ----------
def test_doi_patterns():
    assert doi_from_url("https://pubs.acs.org/doi/10.1021/jacs.5c01234?ref=feed") == "10.1021/jacs.5c01234"
    assert doi_from_url("https://pubs.acs.org/doi/full/10.1021/jacs.5c05555") == "10.1021/jacs.5c05555"
    assert doi_from_url("https://onlinelibrary.wiley.com/doi/10.1002/anie.202512345?af=R") == "10.1002/anie.202512345"
    assert doi_from_url("https://onlinelibrary.wiley.com/doi/abs/10.1002/chem.202500001") == "10.1002/chem.202500001"
    assert doi_from_url("https://pubs.rsc.org/en/content/articlelanding/2025/sc/d5sc01234a") == "10.1039/d5sc01234a"
    assert doi_from_url("http://xlink.rsc.org/?DOI=D5SC09999B") == "10.1039/d5sc09999b"
    assert doi_from_url("https://www.nature.com/articles/s41557-025-01234-5?utm_source=rss") == "10.1038/s41557-025-01234-5"
    assert doi_from_url("https://doi.org/10.1126/science.adx1234") == "10.1126/science.adx1234"
    assert doi_from_url("https://www.science.org/doi/10.1126/science.adx1234") == "10.1126/science.adx1234"
    assert doi_from_url("https://example.org/nothing") is None
    assert normalize_doi("doi:10.1021/JACS.5C01234.") == "10.1021/jacs.5c01234"


def test_feed_doi_extraction(fixture):
    acs = rss.parse_feed(fixture("acs_rss.xml", True))
    assert [w.doi for w in acs.items] == ["10.1021/jacs.5c01234", "10.1021/jacs.5c05555"]
    wiley = rss.parse_feed(fixture("wiley_rss.xml", True))
    assert wiley.items[0].doi == "10.1002/anie.202512345"
    rsc = rss.parse_feed(fixture("rsc_rss.xml", True))
    assert [w.doi for w in rsc.items] == ["10.1039/d5sc01234a", "10.1039/d5sc09999b"]
    nat = rss.parse_feed(fixture("nature_rss.xml", True))
    assert [w.doi for w in nat.items] == ["10.1038/s41557-025-01234-5", "10.1038/s41586-025-09999-1"]


# ---------- image candidates ----------
def test_acs_image_in_description_made_absolute(fixture):
    acs = rss.parse_feed(fixture("acs_rss.xml", True))
    imgs = acs.items[0].images
    assert [(i.url, i.origin) for i in imgs] == [("https://pubs.acs.org/cms/asset/abcd/toc.gif", "summary_img")]
    assert acs.items[1].images == []
    assert acs.items[0].authors == ["Jane Doe", "John Roe"]
    assert acs.items[0].date == "2025-12-01"


def test_wiley_content_image_and_abstract(fixture):
    w = rss.parse_feed(fixture("wiley_rss.xml", True)).items[0]
    assert [(i.url, i.origin) for i in w.images] == [
        ("https://onlinelibrary.wiley.com/cms/asset/xyz/anie202512345-toc-0001-m.jpg", "content_img")]  # 1x1 pixel skipped
    assert len(w.description) >= 300


def test_nature_thumbnail_and_none(fixture):
    items = rss.parse_feed(fixture("nature_rss.xml", True)).items
    assert items[0].images == []
    assert [(i.url, i.origin) for i in items[1].images] == [("https://media.springernature.com/w144/thumb.jpg", "media:thumbnail")]


def test_all_origins():
    xml = b"""<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>t</title>
    <item><title>x</title><link>https://h.org/p/a</link><media:content url="/m.jpg" medium="image"/><media:thumbnail url="t.jpg"/>
    <enclosure url="https://h.org/e.png" type="image/png" length="1"/><description>&lt;img src="s.jpg"&gt;</description></item></channel></rss>"""
    got = {(i.origin, i.url) for i in rss.parse_feed(xml).items[0].images}
    assert got == {("media:content", "https://h.org/m.jpg"), ("media:thumbnail", "https://h.org/p/t.jpg"),
                   ("enclosure", "https://h.org/e.png"), ("summary_img", "https://h.org/p/s.jpg")}


# ---------- OpenAlex / Crossref ----------
def test_inverted_index_and_work(fixture):
    d = json.loads(fixture("openalex_work.json"))
    assert openalex.reconstruct_abstract(d["abstract_inverted_index"]) == "We report a new catalyst for a hydrogenation"
    assert openalex.reconstruct_abstract(None) is None
    assert openalex.reconstruct_abstract({}) is None
    w = openalex.parse_work(d)
    assert w.doi == "10.1021/jacs.5c01234"
    assert w.authors == ["Jane Doe", "John Roe"] and w.keywords == ["hydrogenation"]
    assert (w.primary_field, w.primary_subfield) == ("Chemistry", "Organic Chemistry")
    assert openalex.parse_work({}).doi is None  # robust to missing fields


def test_jats_stripping(fixture):
    item = json.loads(fixture("crossref_item.json"))
    assert crossref.strip_jats(item["abstract"]) == "We report a new catalyst for H 2 activation & more."
    w = crossref.parse_item(item)
    assert w.has_link and w.date == "2025-12-01" and w.authors == ["Jane Doe", "Consortium X"]
    assert crossref.strip_jats(None) is None


# ---------- bot walls / page meta ----------
def test_botwall_detection(fixture):
    cf = fixture("page_cloudflare.html")
    assert pagemeta.detect_bot_wall(200, {}, cf)
    assert pagemeta.detect_bot_wall(403, {}, "forbidden")
    assert pagemeta.detect_bot_wall(200, {"cf-mitigated": "challenge"}, "x")
    assert pagemeta.detect_bot_wall(200, {}, fixture("page_ok.html")) is None
    pm = pagemeta.parse_page("10.1/x", 403, {}, cf, "https://pubs.acs.org/x")
    assert pm.blocked and pm.og_image is None


def test_page_meta(fixture):
    pm = pagemeta.parse_page("10.1021/jacs.5c01234", 200, {}, fixture("page_ok.html"), "https://pubs.acs.org/doi/10.1021/jacs.5c01234")
    assert not pm.blocked
    assert pm.og_image == "https://pubs.acs.org/cms/asset/toc-0001.jpg"
    assert pm.twitter_image == "https://example.org/tw.jpg"
    assert pm.citation_abstract == "We report a new catalyst."
    assert pm.dc_description == "DC description" and pm.og_description == "OG description"
    assert "citation_doi" in pm.citation_tags


def test_feed_bot_wall(fixture):
    fp = rss.parse_feed(fixture("page_cloudflare.html"), status=403)
    assert fp.bot_wall and not fp.items


# ---------- recommendation rules ----------
def _items(urls):
    return [{"doi": f"10.1/{i}", "images": [{"url": u, "origin": "x"}] if u else []} for i, u in enumerate(urls)]


def test_distinct_images():
    assert distinct_image_items(_items(["a.jpg", "b.jpg", None, "logo.png"])) == 2
    assert distinct_image_items(_items(["same.jpg", "same.jpg"])) == 0


def test_image_rule():
    assert recommend_image({"items": 10, "pct_image_distinct": 0.7}, [])[0] == "rss"
    assert recommend_image({"items": 10, "pct_image_distinct": 0.69, "bot_wall": False}, [])[0] == "generated"
    assert recommend_image({"items": 10, "pct_image_distinct": 1.0, "bot_wall": True}, [])[0] == "generated"
    pages = [{"blocked": False, "og_image": "https://x/a.jpg"}, {"blocked": False, "og_image": "https://x/b.jpg"}]
    assert recommend_image({"items": 0}, pages)[0] == "page og:image"
    same = [{"blocked": False, "og_image": "https://x/a.jpg"}] * 2
    assert recommend_image({"items": 0}, same)[0] == "generated"
    logo = [{"blocked": False, "og_image": "https://x/logo.png"}]
    assert recommend_image({}, logo)[0] == "generated"
    blocked = pages[:1] + [{"blocked": True}]
    assert recommend_image({}, blocked)[0] == "generated"


def test_abstract_rule():
    assert recommend_abstract({"pct_abstract": 0.9}, {"pct_abstract": 1.0}, {}, [])[0] == "openalex"
    assert recommend_abstract({"pct_abstract": 0.2}, {"pct_abstract": 0.7}, {}, [])[0] == "crossref"
    assert recommend_abstract({}, {"pct_abstract": 0.1}, {"pct_abstract": 0.8}, [])[0] == "rss description"
    assert recommend_abstract({}, {}, {}, [{"citation_abstract": "x"}])[0] == "page citation_abstract"
    assert recommend_abstract({}, {}, {}, [])[0] == "none"


def test_hotlink_rule():
    ok = lambda s: {"status": s, "is_image": s == 200}  # noqa: E731
    assert recommend_hotlink([{"no_referer": ok(200), "with_referer": ok(200)}]) == "ok"
    assert recommend_hotlink([{"no_referer": ok(403), "with_referer": ok(200)}]) == "ok-any"
    assert recommend_hotlink([{"no_referer": ok(403), "with_referer": ok(403)}]) == "needs proxy"
    assert recommend_hotlink([]) == "untested"
    assert hotlink_verdict(False, True) == "ok-any"
    assert recommend({})["image_source"] == "generated"


def test_image_magic():
    assert looks_like_image(b"\x89PNG\r\n\x1a\n....")
    assert looks_like_image(b"<svg xmlns='x'></svg>")
    assert not looks_like_image(b"<!doctype html><html>")


# ---------- http: cache key + redaction ----------
def test_cache_key_and_redaction():
    base = "https://api.openalex.org/works?filter=a:b"
    secret = base + "&mailto=me%40x.org&api_key=SECRETKEY"
    assert cache_key("GET", base) == cache_key("GET", secret)
    assert "SECRETKEY" not in redact_url(secret) and "mailto" not in redact_url(secret)
    assert cache_key("GET", base) != cache_key("GET", base, {"Referer": "https://r/"})
    assert cache_key("GET", base) == cache_key("GET", base, {"X-Irrelevant": "1"})
    assert cache_key("GET", base) != cache_key("POST", base)


def test_client_never_persists_secrets(tmp_path):
    seen = []

    def handler(req: httpx.Request):
        seen.append((str(req.url), req.headers["user-agent"]))
        return httpx.Response(200, json={"results": []}, headers={"content-type": "application/json"})

    c = HttpClient(cache_dir=tmp_path, contact_email="me@x.org", openalex_api_key="SECRETKEY",
                   transport=httpx.MockTransport(handler), sleep=lambda s: None)
    r = c.get("https://api.openalex.org/works?filter=a:b")
    assert "mailto=me%40x.org" in seen[0][0] and "api_key=SECRETKEY" in seen[0][0]
    assert seen[0][1] == "PaperReels/0.1 (+mailto:me@x.org)"
    assert "SECRETKEY" not in r.url and "me@x.org" not in r.url
    r2 = c.get("https://api.openalex.org/works?filter=a:b")
    assert r2.from_cache and len(seen) == 1
    blob = "".join(p.read_text(errors="ignore") for p in tmp_path.rglob("*") if p.is_file())
    assert "SECRETKEY" not in blob and "me@x.org" not in blob and "me%40x.org" not in blob
    # not added to other hosts
    c.get("https://example.org/a")
    assert "mailto" not in seen[-1][0] and "api_key" not in seen[-1][0]


def test_retry_and_no_email_ua(tmp_path):
    calls = []
    sleeps = []

    def handler(req):
        calls.append(1)
        return httpx.Response(429, headers={"retry-after": "3"}) if len(calls) == 1 else httpx.Response(200, text="ok")

    c = HttpClient(cache_dir=tmp_path, contact_email="", openalex_api_key="", transport=httpx.MockTransport(handler),
                   sleep=sleeps.append)
    assert c.user_agent == "PaperReels/0.1"
    r = c.get("https://example.org/x")
    assert r.status == 200 and len(calls) == 2 and 3.0 in sleeps


def test_redirects_followed(tmp_path):
    def handler(req):
        if req.url.host == "doi.org":
            return httpx.Response(302, headers={"location": "https://pub.example.org/art"})
        return httpx.Response(200, text="hi")

    c = HttpClient(cache_dir=tmp_path, transport=httpx.MockTransport(handler), sleep=lambda s: None)
    r = c.get("https://doi.org/10.1/x")
    assert r.status == 200 and r.url == "https://pub.example.org/art" and r.redirects


def test_config_loads_real_catalog():
    js = load_journals()
    assert len(js) >= 15 and js[0].id == "jacs"
    cr = next(j for j in js if j.id == "chemrxiv")
    assert cr.rss == [] and cr.api and cr.crossref_prefix == "10.26434"
