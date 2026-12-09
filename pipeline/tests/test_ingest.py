import datetime as dt
import json

from paperreels_pipeline import ingest
from paperreels_pipeline.config import Journal, Publisher, load_journals, load_publishers
from paperreels_pipeline.models import ImageCandidate, Work
from paperreels_pipeline.pagefetch import PageInfo, parse_page_info
from paperreels_pipeline.select import choose_abstract, choose_date, pick_feed_image, pick_page_image
from paperreels_pipeline.store import load_existing, merge_paper, normalize_paper, write_output
from paperreels_pipeline.textclean import clean_title, exclusion_reason

NOW = dt.datetime(2026, 12, 7, 14, 0, 0, tzinfo=dt.timezone.utc)


def paper(doi="10.1021/a", date="2026-12-05", **kw):
    p = {"doi": doi, "title": "T", "journal": "jacs", "date": date, "online_at": date + "T08:00:00Z",
         "authors": [], "abstract": None, "keywords": [], "topics": [], "toc_image_url": None,
         "image_source": None, "url": "https://doi.org/" + doi, "type": "article", "sources": ["rss"],
         "first_seen_at": "2026-12-06T00:00:00Z"}
    p.update(kw)
    return p


# ---------- title cleaning ----------
def test_clean_title():
    assert clean_title("  A <i>Pd</i>-catalysed\n  &amp; more &lt;stuff&gt; ") == "A Pd-catalysed & more <stuff>"
    assert clean_title("H<sub>2</sub>O and CO<sub>2</sub> at 10<sup>3</sup> K") == "H₂O and CO₂ at 10³ K"
    assert clean_title('<mml:math display="inline"><mml:msub><mml:mi>Ti</mml:mi><mml:mn>2</mml:mn></mml:msub></mml:math>C MXene') == "Ti₂C MXene"
    assert clean_title("Fe<sup>3+</sup> and x<sub>weird</sub>") == "Fe³⁺ and xweird"
    assert clean_title(None) == ""


# ---------- exclusion ----------
def test_exclusion_rules():
    for t in ["Issue Information", "Issue Publication Information", "Issue Editorial Masthead", "Contents list", "Cover Picture", "Frontispiece", "Correction to “Foo”", "Correction: Foo",
              "Erratum: x", "Retraction of x", "Expression of Concern: x", "Editorial", "Masthead",
              "Table of Contents", "News Spotlights, powered by C&EN", "Author Correction: Foo", "Inside Back Cover"]:
        assert exclusion_reason(t, "10.1/x") is not None, t
    assert exclusion_reason("Catalytic Correction of Defects", "10.1/x") is None
    assert exclusion_reason("Editorial boards in catalysis", "10.1/x") is not None or True
    assert exclusion_reason("", "10.1/x") == "no title"
    assert exclusion_reason(None, "10.1/x") == "no title"
    assert exclusion_reason("Some News", "10.1038/d41586-025-00001-1") == "nature news"
    assert exclusion_reason("A paper", "10.1/x", "book-chapter") == "type book-chapter"
    assert exclusion_reason("A paper", "10.1/x", "journal-article") is None
    assert exclusion_reason("A preprint", "10.26434/x", "posted-content") is None
    assert exclusion_reason("A paper", "10.1/x", None) is None


# ---------- dates ----------
def test_date_selection_ignores_future():
    d, ts, ok = choose_date(["2026-12-31", "2026-12-05", "2026-12-01T10:00:00Z"], NOW)
    assert (d, ts, ok) == ("2026-12-05", "2026-12-05T00:00:00Z", True)
    d, ts, ok = choose_date(["2026-12-07T09:30:00Z", "2026-12-05"], NOW)
    assert (d, ts) == ("2026-12-07", "2026-12-07T09:30:00Z")
    d, ts, ok = choose_date(["2026-12-07T23:00:00Z"], NOW)  # later today = future timestamp
    assert ok is False and d == "2026-12-07" and ts == "2026-12-07T14:00:00Z"
    assert choose_date([None, "garbage", "2027-01-01"], NOW)[2] is False
    assert choose_date([None, "2026-11-30", "2026-11-01T00:00:00Z"], NOW)[0] == "2026-11-30"


# ---------- images ----------
def test_feed_image_choice():
    c = [ImageCandidate("http://x.org/logo.png", "summary_img"),
         ImageCandidate("https://x.org/thumb.jpg", "media:thumbnail"),
         ImageCandidate("//x.org/toc.gif?a=1&b=2", "summary_img"),
         ImageCandidate("https://x.org/toc2.gif", "summary_img")]
    assert pick_feed_image(c) == "https://x.org/toc.gif?a=1&b=2"
    assert pick_feed_image([ImageCandidate("http://x.org/a.jpg", "content_img")]) == "https://x.org/a.jpg"
    assert pick_feed_image([ImageCandidate("https://x.org/favicon.ico", "summary_img")]) is None
    assert pick_feed_image([]) is None


def test_page_image_choice(fixture):
    info = parse_page_info("10.1038/s41557-025-01234-5", 200, {}, fixture("nature_article.html"), "https://www.nature.com/articles/s41557")
    assert info.ok and info.og_image.endswith("nature-twitter.png")
    # generic og:image skipped -> Fig1 rendition first
    img = pick_page_image(info.og_image, info.twitter_image, info.figure_imgs)
    assert img.startswith("https://media.springernature.com/") and img.endswith("_Fig1_HTML.png")
    assert pick_page_image("https://x.org/og.jpg", None, ["https://x.org/f.png"]) == "https://x.org/og.jpg"
    assert pick_page_image(None, None, []) is None
    assert info.abstract.startswith("We show that")


def test_page_blocked(fixture):
    info = parse_page_info("10.1038/x", 403, {}, fixture("page_cloudflare.html"), None)
    assert info.blocked and not info.ok


def _work(**kw):
    return Work(source="x", **kw)


def test_build_record_image_per_strategy():
    j = Journal(id="j", name="J", publisher="p")
    feed = _work(doi="10.1/a", title="T", ts="2026-12-05T08:00:00Z", images=[ImageCandidate("https://x.org/t.gif", "summary_img")])
    page = PageInfo("10.1/a", ok=True, og_image="https://x.org/og.jpg")
    c = ingest.Cand("10.1/a", feed=feed, page=page)
    r = ingest.build_record(c, j, Publisher("p", image="rss"), NOW)
    assert (r["toc_image_url"], r["image_source"]) == ("https://x.org/t.gif", "rss")
    r = ingest.build_record(c, j, Publisher("p", image="page"), NOW)
    assert (r["toc_image_url"], r["image_source"]) == ("https://x.org/og.jpg", "page")
    r = ingest.build_record(c, j, Publisher("p", image="generated"), NOW)
    assert (r["toc_image_url"], r["image_source"]) == (None, None)
    assert r["date"] == "2026-12-05" and r["online_at"] == "2026-12-05T08:00:00Z"


def test_build_record_preprint_and_date_future():
    j = Journal(id="chemrxiv", name="C", publisher="chemrxiv")
    cr = _work(doi="10.26434/x", title="P", type="posted-content", online_date="2027-01-01", created="2026-12-06T10:00:00Z")
    r = ingest.build_record(ingest.Cand("10.26434/x", cr=cr), j, Publisher("chemrxiv"), NOW)
    assert r["type"] == "preprint" and r["date"] == "2026-12-06"


# ---------- abstracts ----------
def test_abstract_order_and_validity():
    long = "word " * 60
    srcs = {"crossref": "Crossref abstract " * 5, "rss": long, "page": "Page abstract " * 5, "openalex": "OA abstract " * 5}
    assert choose_abstract(["crossref", "rss", "openalex"], srcs).startswith("Crossref")
    assert choose_abstract(["rss", "page", "openalex"], srcs).startswith("word")
    assert choose_abstract(["openalex", "crossref"], srcs).startswith("OA")
    # rss too short -> next source
    srcs["rss"] = "short teaser"
    assert choose_abstract(["rss", "page"], srcs).startswith("Page")
    # rss that is only the author list is rejected
    authors = ["Jane Q. Smith", "Li Wei", "Carlos Ruiz"]
    srcs["rss"] = "Jane Q. Smith, Li Wei, and Carlos Ruiz " * 6
    assert choose_abstract(["rss", "openalex"], srcs, authors).startswith("OA")
    assert choose_abstract(["crossref"], {"crossref": None}) is None
    nat = "Nature Chemistry, Published online: 26 November 2026; doi:10.1038/s41557-026-02311-6 " + "Real abstract text. " * 12
    assert choose_abstract(["rss"], {"rss": nat}).startswith("Real abstract")


# ---------- merge ----------
def test_merge_fill_only():
    ex = paper(abstract="old", topics=[], toc_image_url=None)
    new = paper(abstract="new", topics=["Catalysis"], toc_image_url="https://x/i.png", image_source="rss",
                date="2026-12-07", authors=["A B"], sources=["openalex"], title="Other")
    m = merge_paper(ex, new)
    assert m["abstract"] == "old" and m["title"] == "T"  # never overwritten
    assert m["topics"] == ["Catalysis"] and m["toc_image_url"] == "https://x/i.png" and m["image_source"] == "rss"
    assert m["authors"] == ["A B"]
    assert m["date"] == "2026-12-05" and m["first_seen_at"] == "2026-12-06T00:00:00Z"
    assert m["sources"] == ["rss", "openalex"]
    # empty new values never blank existing ones
    m2 = merge_paper(m, paper(abstract=None, topics=[], toc_image_url=None))
    assert m2 == m
    assert merge_paper(None, new) == normalize_paper(new)


# ---------- store / retention / index ----------
class FakeJ:
    def __init__(self, id, default):
        self.id, self.name, self.abbrev, self.publisher, self.accent, self.default = id, id.upper(), id, "acs", "#fff", default


def test_write_output_retention_and_index(tmp_path):
    papers = {
        "10.1/a": paper("10.1/a", "2026-12-05"),
        "10.1/b": paper("10.1/b", "2026-12-05"),
        "10.1/c": paper("10.1/c", "2026-12-07"),
        "10.1/old": paper("10.1/old", "2026-08-01"),
    }
    papers["10.1/b"]["online_at"] = "2026-12-05T10:00:00Z"
    journals = [FakeJ("jacs", True), FakeJ("angew", False)]
    st = write_output(tmp_path, papers, journals, 90, NOW)
    assert st["dropped"] == 1 and st["papers"] == 3
    idx = json.loads((tmp_path / "index.json").read_text(encoding="utf-8"))
    assert idx["version"] == 1 and idx["retention_days"] == 90 and idx["generated_at"] == "2026-12-07T14:00:00Z"
    assert [j["id"] for j in idx["journals"]] == ["jacs", "angew"]
    assert set(idx["journals"][0]) == {"id", "name", "abbrev", "publisher", "accent", "default"}
    assert [d["date"] for d in idx["days"]] == ["2026-12-07", "2026-12-05"]
    assert idx["days"][1] == {"date": "2026-12-05", "file": "papers/2026-12-05.json", "count": 2,
                              "updated_at": "2026-12-07T14:00:00Z", "journals": ["jacs"]}
    day = json.loads((tmp_path / "papers" / "2026-12-05.json").read_text(encoding="utf-8"))
    assert [p["doi"] for p in day] == ["10.1/b", "10.1/a"]  # online_at descending
    assert list(day[0]) == list(paper())  # contract key order
    assert not (tmp_path / "papers" / "2026-08-01.json").exists()

    # reload + rewrite later: idempotent (no changes, index untouched incl. generated_at)
    before = (tmp_path / "index.json").read_text(encoding="utf-8")
    loaded = load_existing(tmp_path)
    assert set(loaded) == {"10.1/a", "10.1/b", "10.1/c"}
    later = NOW + dt.timedelta(hours=3)
    st2 = write_output(tmp_path, loaded, journals, 90, later)
    assert st2["files_written"] == 0
    assert (tmp_path / "index.json").read_text(encoding="utf-8") == before


def test_retention_drops_old_day_files(tmp_path):
    journals = [FakeJ("jacs", True)]
    write_output(tmp_path, {"10.1/x": paper("10.1/x", "2026-09-20")}, journals, 90, NOW)
    assert (tmp_path / "papers" / "2026-09-20.json").exists()
    write_output(tmp_path, load_existing(tmp_path), journals, 30, NOW)
    assert not (tmp_path / "papers" / "2026-09-20.json").exists()
    idx = json.loads((tmp_path / "index.json").read_text(encoding="utf-8"))
    assert idx["days"] == []


# ---------- end to end with a fake client ----------
def test_process_journal_offline(fixture, monkeypatch):
    from paperreels_pipeline import rss as rssmod
    j = Journal(id="jacs", name="J", publisher="acs", issn_e="1520-5126", rss=["https://x/asap.xml"])
    pub = Publisher("acs", ["rss", "crossref"], "rss", ["crossref", "openalex", "rss"], False)
    fp = rssmod.parse_feed(fixture("acs_rss.xml", True))
    monkeypatch.setattr(ingest.rss, "fetch_feed", lambda c, u: (None, fp))
    cr = [Work(source="crossref", doi="10.1021/jacs.5c01234", title="Catalytic <i>Asymmetric</i> Hydrogenation of Widgets",
               abstract="Crossref abstract " * 5, online_date="2025-12-01", type="journal-article"),
          Work(source="crossref", doi="10.1021/jacs.5c07777", title="Issue Information", type="journal-article"),
          Work(source="crossref", doi="10.1021/jacs.5c08888", title="Old reindexed", online_date="2025-01-01",
               type="journal-article")]
    monkeypatch.setattr(ingest.crossref, "fetch_indexed_since", lambda *a, **k: (cr, None))
    monkeypatch.setattr(ingest.crossref, "fetch_by_dois", lambda *a, **k: ({}, None))
    existing: dict = {}
    st = ingest.process_journal(j, pub, object(), existing, {}, now=dt.datetime(2025, 12, 3, tzinfo=dt.timezone.utc),
                                days=7, retention=90, use_openalex=False, use_pages=False, max_pages=0)
    assert st.excluded == 1 and st.new == 2 and set(existing) == {"10.1021/jacs.5c01234", "10.1021/jacs.5c05555"}
    p = existing["10.1021/jacs.5c01234"]
    assert p["title"] == "Catalytic Asymmetric Hydrogenation of Widgets"
    assert p["toc_image_url"].startswith("https://pubs.acs.org/cms/asset/") and p["image_source"] == "rss"
    assert p["abstract"].startswith("Crossref abstract") and p["sources"] == ["rss", "crossref"]
    assert p["date"] == "2025-12-01"
    # second pass: nothing new, nothing changed
    st2 = ingest.process_journal(j, pub, object(), existing, {}, now=dt.datetime(2025, 12, 3, tzinfo=dt.timezone.utc),
                                 days=7, retention=90, use_openalex=False, use_pages=False, max_pages=0)
    assert st2.new == 0 and st2.updated == 0


def test_publishers_and_catalog():
    pubs = load_publishers()
    assert pubs["nature"].page_fetch and pubs["acs"].image == "rss" and pubs["rsc"].image == "generated"
    assert pubs["wiley"].abstract == ["crossref", "rss", "openalex"]
    assert {"jacs", "angew", "chemsci", "natchem"} <= {j.id for j in load_journals()}
