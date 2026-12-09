"""Per-journal archive (archive_days) and the one-time backfill queue."""
import datetime as dt
import json

from paperreels_pipeline.config import journal_from_dict
from paperreels_pipeline.ingest import backfill_queue, load_backfill
from paperreels_pipeline.store import write_output

NOW = dt.datetime(2026, 12, 7, 12, tzinfo=dt.timezone.utc)


def J(jid, **kw):
    return journal_from_dict({"id": jid, "name": jid, "abbrev": jid, "publisher": "x", **kw})


def paper(doi, journal, date):
    return {"doi": doi, "title": doi, "journal": journal, "date": date, "online_at": date + "T00:00:00Z",
            "authors": [], "abstract": None, "keywords": [], "topics": [], "toc_image_url": None,
            "image_source": None, "url": "https://doi.org/" + doi}


def test_archive_days_config():
    j = J("orgsyn", archive_days=1095)
    assert j.archive_days == 1095 and j.retention(90) == 1095
    assert J("jacs").retention(90) == 90
    assert J("x", archive_days=30).retention(90) == 90  # never shorter than the global retention


def test_write_output_keeps_long_archive_per_journal(tmp_path):
    papers = {
        "a": paper("a", "jacs", "2026-12-01"),
        "b": paper("b", "jacs", "2026-08-01"),      # past 90 days: dropped
        "c": paper("c", "orgsyn", "2024-06-01"),    # within 3 years: kept
        "d": paper("d", "orgsyn", "2023-06-01"),    # past 3 years: dropped
    }
    st = write_output(tmp_path, papers, [J("jacs"), J("orgsyn", archive_days=1095)], 90, NOW)
    assert st["papers"] == 2 and st["dropped"] == 2
    idx = json.loads((tmp_path / "index.json").read_text())
    assert [d["date"] for d in idx["days"]] == ["2026-12-01", "2024-06-01"]
    assert idx["retention_days"] == 90
    by = {j["id"]: j for j in idx["journals"]}
    assert by["orgsyn"]["archive_days"] == 1095 and "archive_days" not in by["jacs"]


def test_backfill_queue():
    by_id = {"jacs": J("jacs"), "orgsyn": J("orgsyn", archive_days=1095), "joc": J("joc")}
    existing = {"a": paper("a", "jacs", "2026-12-01"), "b": paper("b", "joc", "2026-12-01")}
    ids = ["jacs", "orgsyn", "joc"]
    # nothing recorded: every journal, the longest missing stretch first (orgsyn: 3 years, no papers)
    assert backfill_queue(ids, by_id, {}, existing, 90, NOW) == ["orgsyn", "jacs", "joc"]
    # orgsyn already has recent papers: its missing 3 years still come first
    with_recent = {**existing, "c": paper("c", "orgsyn", "2026-11-24"), "d": paper("d", "jacs", "2026-09-20")}
    assert backfill_queue(ids, by_id, {}, with_recent, 90, NOW) == ["orgsyn", "joc", "jacs"]
    done = {"jacs": "2026-09-08", "orgsyn": "2023-12-08", "joc": "2026-09-10"}  # joc: 2 days of drift is fine
    assert backfill_queue(ids, by_id, done, existing, 90, NOW) == []
    # archive made longer later: filled again
    assert backfill_queue(ids, by_id, {**done, "orgsyn": "2025-12-07"}, existing, 90, NOW) == ["orgsyn"]


def test_load_backfill_tolerates_bad_files(tmp_path):
    p = tmp_path / "backfill.json"
    assert load_backfill(p) == {}
    p.write_text("not json")
    assert load_backfill(p) == {}
    p.write_text(json.dumps({"jacs": "2026-09-08", "bad": 3}))
    assert load_backfill(p) == {"jacs": "2026-09-08"}


def test_old_archive_papers_get_a_page_image_once(monkeypatch):
    from paperreels_pipeline import ingest
    from paperreels_pipeline.config import Journal, Publisher
    from paperreels_pipeline.pagefetch import PageInfo
    from paperreels_pipeline.store import normalize_paper

    j = Journal(id="natchem", name="NC", publisher="nature", issn_e="1755-4349")
    pub = Publisher("nature", ["crossref"], "page", ["rss", "page", "openalex"], True)
    monkeypatch.setattr(ingest.crossref, "fetch_indexed_since", lambda *a, **k: ([], None))
    fetched = []

    def fake_page(client, doi):
        fetched.append(doi)
        return PageInfo(doi, ok=True, og_image="https://media.springernature.com/lw685/x/" + doi[-1] + ".png")

    monkeypatch.setattr(ingest, "fetch_page", fake_page)
    old = {"10.1038/s41557-026-1": "2026-10-01", "10.1038/s41557-026-2": "2026-10-02"}
    existing = {d: normalize_paper(dict(paper(d, "natchem", day), topics=["t"], abstract="a"))
                for d, day in old.items()}
    attempts = {"10.1038/s41557-026-2": "2026-10-03T00:00:00Z"}  # tried before: not again
    ingest.process_journal(j, pub, object(), existing, attempts, now=NOW, days=3, retention=90, use_openalex=False,
                           use_pages=True, max_pages=10)
    assert fetched == ["10.1038/s41557-026-1"]
    assert existing["10.1038/s41557-026-1"]["toc_image_url"].endswith("/1.png")
    assert existing["10.1038/s41557-026-2"]["toc_image_url"] is None
    assert "10.1038/s41557-026-1" in attempts
    fetched.clear()
    ingest.process_journal(j, pub, object(), existing, attempts, now=NOW, days=3, retention=90, use_openalex=False,
                           use_pages=True, max_pages=10)
    assert fetched == []


def test_related_article_thumbnails_are_not_this_papers_figure():
    from paperreels_pipeline.pagefetch import figure_images, foreign_figure

    own = "https://media.springernature.com/lw685/springer-static/image/art%3A10.1038%2Fs41467-026-1/MediaObjects/41467_2026_1_Fig1_HTML.png"
    other = "https://media.springernature.com/w215h120/springer-static/image/art%3A10.1038%2Fs41467-022-29466-3/MediaObjects/41467_2022_29466_Fig1_HTML.png"
    assert foreign_figure(other, "10.1038/s41467-026-1") and not foreign_figure(own, "10.1038/s41467-026-1")
    assert not foreign_figure("https://www.science.org/cms/x.gif", "10.1126/science.1")
    html = f'<aside><img src="{other}"></aside><figure><img src="{own}"></figure>'
    assert figure_images(html, None, "10.1038/s41467-026-1") == [own]
    assert figure_images(f'<aside><img src="{other}"></aside>', None, "10.1038/s41467-026-1") == []


def test_page_retry_while_young():
    from paperreels_pipeline.ingest import page_due

    a = {"x": "2026-12-07T00:00:00Z"}  # 12 h before NOW
    assert page_due("new", "2026-12-07", a, NOW)
    assert page_due("x", "2026-12-06", a, NOW)                                   # young, 12 h ago: again
    assert not page_due("x", "2026-12-06", {"x": "2026-12-07T06:00:00Z"}, NOW)    # 6 h ago: wait
    assert not page_due("x", "2026-11-20", a, NOW)                               # too old: once is enough


def test_wrong_figure_dropped_and_young_page_retried(monkeypatch):
    from paperreels_pipeline import ingest
    from paperreels_pipeline.config import Journal, Publisher
    from paperreels_pipeline.pagefetch import PageInfo
    from paperreels_pipeline.store import normalize_paper

    j = Journal(id="natcommun", name="NC", publisher="nature", issn_e="2041-1723")
    pub = Publisher("nature", ["crossref"], "page", ["rss", "page", "openalex"], True)
    monkeypatch.setattr(ingest.crossref, "fetch_indexed_since", lambda *a, **k: ([], None))
    own = "https://media.springernature.com/lw685/springer-static/image/art%3A10.1038%2Fs41467-026-{}/MediaObjects/Fig1_HTML.png"
    monkeypatch.setattr(ingest, "fetch_page", lambda client, doi: PageInfo(doi, ok=True, figure_imgs=[own.format(doi[-1])]))
    wrong = own.format("9").replace("026-9", "022-9")
    existing = {
        "10.1038/s41467-026-1": dict(paper("10.1038/s41467-026-1", "natcommun", "2026-12-06"), toc_image_url=wrong,
                                     image_source="page"),
        "10.1038/s41467-026-2": paper("10.1038/s41467-026-2", "natcommun", "2026-12-06"),
        "10.1038/s41467-026-3": paper("10.1038/s41467-026-3", "natcommun", "2026-12-06"),
    }
    existing = {d: normalize_paper(dict(p, topics=["t"], abstract="a")) for d, p in existing.items()}
    attempts = {"10.1038/s41467-026-1": "2026-12-06T01:00:00Z", "10.1038/s41467-026-2": "2026-12-06T01:00:00Z",
                "10.1038/s41467-026-3": "2026-12-07T09:00:00Z"}  # 3: tried 3 h ago, not yet
    st = ingest.process_journal(j, pub, object(), existing, attempts, now=NOW, days=3, retention=90,
                                use_openalex=False, use_pages=True, max_pages=10)
    assert existing["10.1038/s41467-026-1"]["toc_image_url"] == own.format("1")
    assert existing["10.1038/s41467-026-2"]["toc_image_url"] == own.format("2")
    assert existing["10.1038/s41467-026-3"]["toc_image_url"] is None
    assert "1 wrong figures dropped" in st.notes
