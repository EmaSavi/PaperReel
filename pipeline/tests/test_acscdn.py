"""ACS TOC graphics from the image CDN (highest-numbered image of the article)."""
import datetime as dt

from paperreels_pipeline import acscdn, ingest
from paperreels_pipeline.config import Journal, Publisher
from paperreels_pipeline.store import normalize_paper

NOW = dt.datetime(2026, 12, 9, 12, tzinfo=dt.timezone.utc)
BASE = "https://acs.silverchair-cdn.com/acs/content_public/journal/jacsat/pap/10.1021_jacs.6c10655/1/ja6c10655_"


class R:
    def __init__(self, status):
        self.status = status

    @property
    def ok(self):
        return self.status == 200


class FakeCDN:
    def __init__(self, files, fail=()):
        self.files, self.fail, self.asked = set(files), set(fail), []

    def get(self, url, **kw):
        self.asked.append(url)
        return R(503 if url in self.fail else 200 if url in self.files else 403)


def test_image_base():
    assert acscdn.image_base("jacs", "10.1021/jacs.6c10655") == BASE
    assert acscdn.image_base("orglett", "10.1021/acs.orglett.6c04234").endswith("/orlef7/pap/10.1021_acs.orglett.6c04234/1/ol6c04234_")
    assert acscdn.image_base("joc", "10.1021/acs.joc.6c01917") is None      # file stem has a check character
    assert acscdn.image_base("jacs", "10.1021/jacs.weird") is None


def test_toc_graphic_is_the_last_image_png_or_svg():
    files = [BASE + "0001.svg", BASE + "0002.png", BASE + "0003.png", BASE + "0004.svg"]
    assert acscdn.toc_image(FakeCDN(files), "jacs", "10.1021/jacs.6c10655") == (BASE + "0004.svg", False)
    assert acscdn.toc_image(FakeCDN(files[:3]), "jacs", "10.1021/jacs.6c10655") == (BASE + "0003.png", False)
    assert acscdn.toc_image(FakeCDN([]), "jacs", "10.1021/jacs.6c10655") == (None, False)
    assert acscdn.toc_image(FakeCDN(files, fail=[BASE + "0002.png"]), "jacs", "10.1021/jacs.6c10655") == (None, True)


def test_acs_fill_for_stored_papers(monkeypatch):
    j = Journal(id="jacs", name="JACS", publisher="acs", issn_e="1520-5126")
    pub = Publisher("acs", ["crossref"], "rss", ["crossref"], False)
    monkeypatch.setattr(ingest.crossref, "fetch_indexed_since", lambda *a, **k: ([], None))
    monkeypatch.setattr(acscdn, "toc_image", lambda client, jid, doi: (BASE + "0006.png", False) if doi.endswith("10655") else (None, False))
    paper = lambda doi, date: normalize_paper({"doi": doi, "title": doi, "journal": "jacs", "date": date, "online_at": date + "T00:00:00Z",
                                               "authors": [], "abstract": "a", "keywords": [], "topics": ["t"], "toc_image_url": None,
                                               "image_source": None, "url": "https://doi.org/" + doi})
    existing = {d: paper(d, day) for d, day in {"10.1021/jacs.6c10655": "2026-10-01", "10.1021/jacs.6c20560": "2026-12-08"}.items()}
    attempts = {}
    st = ingest.process_journal(j, pub, object(), existing, attempts, now=NOW, days=3, retention=90,
                                use_openalex=False, use_pages=True, max_pages=10)
    assert existing["10.1021/jacs.6c10655"]["toc_image_url"] == BASE + "0006.png"
    assert existing["10.1021/jacs.6c10655"]["image_source"] == "cdn"
    assert existing["10.1021/jacs.6c20560"]["toc_image_url"] is None
    assert "acs cdn images 1" in st.notes and set(attempts) == {"acs:10.1021/jacs.6c10655", "acs:10.1021/jacs.6c20560"}
