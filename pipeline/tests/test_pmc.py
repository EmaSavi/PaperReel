"""Graphical abstracts from PubMed Central (open-access RSC papers)."""
import datetime as dt

from paperreels_pipeline import ingest, pmc
from paperreels_pipeline.config import Journal, Publisher
from paperreels_pipeline.store import normalize_paper

NOW = dt.datetime(2026, 12, 9, 12, tzinfo=dt.timezone.utc)
GA = "https://pmc-oa-opendata.s3.amazonaws.com/PMC1.1/d6sc00001a-ga.webp"


def test_graphical_abstract_from_listing():
    keys = lambda *ks: "".join(f"<Contents><Key>{k}</Key></Contents>" for k in ks)
    listing = keys("PMC1.1/PMC1.1.xml", "PMC1.1/d6sc00001a-f1.webp", "PMC1.1/d6sc00001a-ga.webp",
                   "PMC1.2/d6sc00001a-f1.webp", "PMC1.2/d6sc00001a-ga.webp", "PMC1.2/SC-OLF-s001.pdf")
    assert pmc.graphical_abstract(listing) == pmc.BUCKET + "PMC1.2/d6sc00001a-ga.webp"   # latest version
    assert pmc.graphical_abstract(keys("PMC1.1/d6sc00001a-f1.webp")) == pmc.BUCKET + "PMC1.1/d6sc00001a-f1.webp"
    assert pmc.graphical_abstract(keys("PMC1.1/PMC1.1.pdf")) is None


def paper(doi, date, image=None):
    return normalize_paper({"doi": doi, "title": doi, "journal": "chemsci", "date": date, "online_at": date + "T00:00:00Z",
                            "authors": [], "abstract": "a", "keywords": [], "topics": ["t"], "toc_image_url": image,
                            "image_source": "pmc" if image else None, "url": "https://doi.org/" + doi})


def test_pmc_images_for_stored_papers(monkeypatch):
    j = Journal(id="chemsci", name="CS", publisher="rsc", issn_e="2041-6539")
    pub = Publisher("rsc", ["crossref"], "generated", ["openalex"], False, pmc_images=True)
    monkeypatch.setattr(ingest.crossref, "fetch_indexed_since", lambda *a, **k: ([], None))
    asked = []
    monkeypatch.setattr(pmc, "pmcids", lambda client, dois: (asked.extend(dois), {"10.1039/d6sc00001a": "PMC1"})[1:] + (None,))
    monkeypatch.setattr(pmc, "fetch_image", lambda client, pmcid: (GA, False))
    existing = {d: paper(d, day) for d, day in
                {"10.1039/d6sc00001a": "2026-10-01", "10.1039/d6sc00002a": "2026-12-08"}.items()}
    existing["10.1039/d6sc00003a"] = paper("10.1039/d6sc00003a", "2026-12-08", image="https://x/y.png")
    attempts = {}
    st = ingest.process_journal(j, pub, object(), existing, attempts, now=NOW, days=3, retention=90,
                                use_openalex=False, use_pages=True, max_pages=10)
    assert asked == ["10.1039/d6sc00002a", "10.1039/d6sc00001a"]          # newest first, imaged papers skipped
    assert existing["10.1039/d6sc00001a"]["toc_image_url"] == GA
    assert existing["10.1039/d6sc00001a"]["image_source"] == "pmc"
    assert existing["10.1039/d6sc00002a"]["toc_image_url"] is None        # not in PMC yet
    assert "pmc images 1" in st.notes and set(attempts) == {"pmc:10.1039/d6sc00001a", "pmc:10.1039/d6sc00002a"}
    asked.clear()
    ingest.process_journal(j, pub, object(), existing, attempts, now=NOW + dt.timedelta(hours=2), days=3, retention=90,
                           use_openalex=False, use_pages=True, max_pages=10)
    assert asked == []                                                     # looked up again only after a day
    ingest.process_journal(j, pub, object(), existing, attempts, now=NOW + dt.timedelta(hours=25), days=3, retention=90,
                           use_openalex=False, use_pages=True, max_pages=10)
    assert asked == ["10.1039/d6sc00002a"]
