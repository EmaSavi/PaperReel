import datetime as dt

from paperreels_pipeline import chemfilter as cf, ingest
from paperreels_pipeline.config import Journal, Publisher
from paperreels_pipeline.models import Work
from paperreels_pipeline.textclean import journal_rule_reason, page_span

NOW = dt.datetime(2026, 12, 7, 14, 0, 0, tzinfo=dt.timezone.utc)

KEEP = [  # real-ish titles/abstracts from Nature Communications / Nature / Science / Chem
    ("Nickel-catalyzed enantioselective C(sp3)-C(sp3) cross-coupling of alkyl halides",
     "Chiral ligands enable the asymmetric synthesis of stereocenters via nickel catalysis."),
    ("Cooperative nickel catalysis as a unifying strategy for C(sp3)-C(sp3) coupling", None),
    ("Practical synthesis of chetomin-type alkaloids", "The natural product chetomin ... total synthesis ..."),
    ("A layered crystalline lithium-organic-framework electrolyte for all-solid-state batteries", None),
    ("Polymorphic topological retrocycloaddition enables controllable polymer synthesis", None),
    ("Photoredox catalysis enables late-stage C-H fluorination of arenes", None),
    ("Counter-ion confinement reverses ion selectivity in subnanometer channels",
     "Ion transport and adsorption in covalent organic framework membranes with electrolyte solutions."),
]
DROP = [
    ("Mechanisms of nucleosome disruption shape epigenetic inheritance pathways",
     "Maintaining cell identity requires duplicating the genome and chromatin in mice cells."),
    ("Continuous input drives motor cortical dynamics during reaching", "Neurons in the motor cortex of monkeys"),
    ("A Martian meteorite that formed 4.1 billion years ago", "planetary crust"),
    ("Surface-code logical operations on a superconducting quantum processor", "qubits"),
    ("AI-based digital pathology defines spatial border ecosystems in triple-negative breast cancer",
     "tumor patients cohort"),
    ("Abrupt surface water decline during 2023-2024 record warming", "climate hydrological cycle"),
    ("Deliberate translocation of two wallaby species to Wallacea", "early humans colonized islands"),
    ("Engineered protein circuits for cancer therapy", "T cells tumor immune"),
]


def test_keyword_classifier_keeps_chemistry_drops_other():
    for t, a in KEEP:
        d = cf.classify(t, a)
        assert d.keep and d.basis == "kw", (t, d)
    for t, a in DROP:
        d = cf.classify(t, a)
        assert not d.keep and d.basis == "kw", (t, d)


def test_borderline_is_documented():
    # generic materials/physics paper without chemistry vocabulary: dropped by keywords alone
    assert not cf.classify("Ultrafast carrier dynamics in a two-dimensional semiconductor", None).keep
    # OpenAlex "Materials Chemistry" is a soft label (device/solid-state physics lives there): still dropped
    assert not cf.classify("Ultrafast carrier dynamics in a two-dimensional semiconductor", None,
                           "Materials Science", "Materials Chemistry").keep
    # ... but kept with chemical vocabulary (perovskite nanocrystals, photoluminescence, ligands)
    assert cf.classify("Ligand engineering of perovskite nanocrystals for bright photoluminescence", None,
                       "Materials Science", "Materials Chemistry").keep


def test_openalex_topic_decides_first():
    assert cf.classify("Untitled", None, "Chemistry", "Organic Chemistry").basis == "oa"
    assert cf.classify("Untitled", None, "Chemical Engineering", "Catalysis").keep
    assert cf.classify("Cell stuff", "mice neurons", "Neuroscience", "Cognitive Neuroscience").basis == "oa"
    assert not cf.classify("Cell stuff", "mice neurons", "Neuroscience", "Cognitive Neuroscience").keep
    # soft subfield needs keyword support
    assert not cf.classify("Protein folding dynamics in yeast", None, "Biochemistry, Genetics and Molecular Biology",
                           "Biochemistry").keep
    assert cf.classify("Enzymatic synthesis of a natural product", "catalytic cascade, enzyme",
                       "Biochemistry, Genetics and Molecular Biology", "Biochemistry").keep
    # OpenAlex mislabel overridden only by overwhelming chemistry text
    strong = ("Enantioselective nickel-catalyzed cross-coupling", "photoredox catalysis, asymmetric synthesis, "
              "ligand, C-H activation, organometallic, stereoselective total synthesis")
    assert cf.classify(*strong, "Medicine", "Pharmacology").keep
    assert not cf.classify("A catalytic role of ligand binding in patients", None, "Medicine", "Pharmacology").keep


def test_subjects_decision():
    assert cf.subjects_decision(["Organic chemistry", "Catalysis"]) is True
    assert cf.subjects_decision(["Neuroscience", "Cell biology"]) is False
    assert cf.subjects_decision([]) is None


def test_nature_research_only_rule():
    f = lambda doi, t="A paper": journal_rule_reason("nature", "nature", doi, t, None, None, True)
    assert f("10.1038/s41586-026-01234-5") is None
    assert f("10.1038/d41586-026-00001-1") is not None
    # other Nature-family journals are not restricted by this rule
    assert journal_rule_reason("natchem", "nature", "10.1038/s41557-026-1", "x", None, None, True) is None


def test_science_research_only_rule():
    long = "x" * 900
    f = lambda t, ab, page, cr=True: journal_rule_reason("science", "aaas", "10.1126/science.aaa", t, ab, page, cr)
    assert f("Practical synthesis of alkaloids", long, "1121-1125") is None       # Report
    assert f("Mars' dynamic habitability", long, "1072-1081") is None             # Review
    assert f("A first-release article", long, None) is None
    assert f("Deception in motion", "Group motion may have evolved", "935-937") is not None   # Perspective
    assert f("In Other Journals", "Editors' selections from the literature", "961-962") is not None
    assert f("Unmet desire for science in policy", "y" * 700, "1041-1041") is not None  # editorial, 1 page
    assert f("Erratum for the Research Article “X”", None, None) is not None
    assert f("Anything", long, None, cr=False) is not None                        # undetermined until Crossref knows it
    assert page_span("1090-1095") == 6 and page_span("e12") is None and page_span(None) is None


def test_cell_interviews_excluded():
    assert journal_rule_reason("chem", "cell", "10.1016/j.chempr.1", "Chem at 10: Omar M. Yaghi", None, None, True)
    assert not journal_rule_reason("chem", "cell", "10.1016/j.chempr.2", "Mechano-redox catalysis", None, None, True)


def test_chemrxiv_preprint_mapping():
    j = Journal(id="chemrxiv", name="ChemRxiv", publisher="chemrxiv", crossref_prefix="10.26434")
    cr = Work(source="crossref", doi="10.26434/chemrxiv-2026-abcde", title="A preprint on <i>MOFs</i>",
              type="posted-content", online_date="2026-12-04", created="2026-12-05T01:00:00Z")
    r = ingest.build_record(ingest.Cand(cr.doi, cr=cr), j, Publisher("chemrxiv"), NOW)
    assert r["type"] == "preprint" and r["date"] == "2026-12-04" and r["title"] == "A preprint on MOFs"


def test_crossref_posted_date():
    from paperreels_pipeline.crossref import parse_item
    w = parse_item({"DOI": "10.26434/x", "type": "posted-content", "title": ["T"],
                    "posted": {"date-parts": [[2026, 12, 3]]}, "published-online": {"date-parts": [[2026, 12, 9]]},
                    "page": "1-5"})
    assert w.online_date == "2026-12-03" and w.page == "1-5"


def test_process_journal_chemistry_filter_and_memory(monkeypatch):
    j = Journal(id="natcommun", name="NC", publisher="nature", issn_e="2041-1723", scope="chemistry")
    pub = Publisher("nature", ["crossref"], "page", ["rss", "page", "openalex"], False)
    cr = [Work(source="crossref", doi="10.1038/s41467-026-1", title="Nickel-catalyzed enantioselective cross-coupling",
               abstract="catalysis ligand asymmetric synthesis " * 3, online_date="2026-12-05", type="journal-article"),
          Work(source="crossref", doi="10.1038/s41467-026-2", title="Cortical neurons in mice",
               abstract="neurons brain cortex " * 3, online_date="2026-12-05", type="journal-article")]
    monkeypatch.setattr(ingest.crossref, "fetch_indexed_since", lambda *a, **k: (cr, None))
    existing, excluded, clog = {}, {}, []
    st = ingest.process_journal(j, pub, object(), existing, {}, now=NOW, days=7, retention=90, use_openalex=False,
                                use_pages=False, max_pages=0, excluded=excluded, clog=clog)
    assert set(existing) == {"10.1038/s41467-026-1"} and st.chem_excluded == 1
    assert excluded["10.1038/s41467-026-2"]["basis"] == "kw" and len(clog) == 2
    # second run: nothing new, the excluded paper is re-evaluated (kw basis, recent) and stays excluded
    st2 = ingest.process_journal(j, pub, object(), existing, {}, now=NOW, days=7, retention=90, use_openalex=False,
                                 use_pages=False, max_pages=0, excluded=excluded, clog=[])
    assert st2.new == 0 and set(existing) == {"10.1038/s41467-026-1"}


def test_crossref_online_date_beats_issue_date_feed():
    f = lambda feed_ts, on: ingest.date_candidates(ingest.Cand(
        "10.1/x", feed=Work(source="rss", ts=feed_ts), cr=Work(source="crossref", online_date=on, created="2026-10-22T10:00:00Z")))
    assert f("2026-12-01T11:00:00Z", "2026-10-22")[0] == "2026-10-22"        # Wiley issue date in feed
    assert f("2026-10-22T09:30:00Z", "2026-10-22")[0] == "2026-10-22T09:30:00Z"  # same day: keep the time
