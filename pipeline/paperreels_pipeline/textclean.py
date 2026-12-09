"""Title cleaning and the non-research exclusion rules."""
from __future__ import annotations

import html
import re

from bs4 import BeautifulSoup, NavigableString

_SUB = str.maketrans("0123456789+-=()aeoxhklmnpst", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₒₓₕₖₗₘₙₚₛₜ")
_SUP = str.maketrans("0123456789+-=()ni", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ")
_SUB_OK = set("0123456789+-=()aeoxhklmnpst")
_SUP_OK = set("0123456789+-=()ni")
_MINUS = str.maketrans({"\u2212": "-", "\u2013": "-"})


def _script(text: str, kind: str) -> str:
    t = text.strip()
    plain = t.translate(_MINUS)
    ok = _SUB_OK if kind == "sub" else _SUP_OK
    if plain and all(c in ok for c in plain):
        return plain.translate(_SUB if kind == "sub" else _SUP)
    return t


def clean_text(raw: str | None) -> str:
    """Strip HTML/MathML tags, decode entities, sub/sup -> Unicode where trivial, collapse whitespace."""
    if not raw:
        return ""
    s = str(raw)
    if "<" in s or "&" in s:
        soup = BeautifulSoup(s, "html.parser")
        for tag in reversed(soup.find_all(["sub", "sup", "mml:msub", "mml:msup", "msub", "msup"])):
            name = tag.name.split(":")[-1]
            kind = "sub" if name in ("sub", "msub") else "sup"
            if name in ("msub", "msup"):
                kids = [c for c in tag.children if getattr(c, "name", None) or str(c).strip()]
                if len(kids) >= 2:
                    base = kids[0].get_text() if hasattr(kids[0], "get_text") else str(kids[0])
                    scr = "".join(k.get_text() if hasattr(k, "get_text") else str(k) for k in kids[1:])
                    tag.replace_with(NavigableString(base.strip() + _script(scr, kind)))
                    continue
            tag.replace_with(NavigableString(_script(tag.get_text(), kind)))
        s = soup.get_text()
        s = html.unescape(s)  # double-encoded entities
    s = s.replace("\xa0", " ")
    return " ".join(s.split())


def clean_title(raw: str | None) -> str:
    return clean_text(raw)


_EXCLUDE_RE = re.compile(
    r"^\s*(?:"
    r"issue information|issue publication information|issue editorial masthead|contents list\b|cover picture|cover profile|cover feature|cover image|cover art|frontispiece|"
    r"(?:inside |outside )?(?:front |back )?cover\b|graphical contents|"
    r"correction to\b|correction:|correction$|corrigendum|erratum|errata|"
    r"(?:author|publisher|addition|expression) correction|"
    r"retraction|retracted|expression of concern|"
    r"editorial\b|masthead|table of contents|contents:|"
    r"masthead|front matter|back matter|index to volume|author index|subject index|"
    r"publisher'?s note|news spotlights?|news and views|in this issue|spotlights? on\b"
    r")",
    re.I,
)
_NATURE_NEWS_RE = re.compile(r"^10\.1038/d41586-", re.I)
OK_TYPES = {"journal-article", "posted-content"}


def exclusion_reason(title: str | None, doi: str | None = None, cr_type: str | None = None) -> str | None:
    """None when the item is a research paper; otherwise a short reason."""
    if not title or not title.strip():
        return "no title"
    if doi and _NATURE_NEWS_RE.match(doi):
        return "nature news"
    if cr_type and cr_type not in OK_TYPES:
        return f"type {cr_type}"
    if _EXCLUDE_RE.match(title):
        return "non-research title"
    return None


# ------------------------------------------------------------------ per-journal content rules
_NATURE_RESEARCH_DOI = re.compile(r"^10\.1038/s41586-", re.I)
_SCIENCE_NONRESEARCH_TITLE = re.compile(
    r"^\s*(?:in science journals|in other journals|new products|editors['’] choice|erratum for|"
    r"editorial expression of concern|retraction of|this week in science|working life|"
    r"letters?$|podcast|science careers|books? et al|policy forum$)", re.I)
SCIENCE_MIN_ABSTRACT = 500   # Research Articles/Reports/Reviews carry a ~900-1000 char abstract; news, perspectives,
SCIENCE_MIN_PAGES = 3        # editorials, letters only a one-sentence teaser (<= ~140 chars) or 1-2 pages
_PAGE_RE = re.compile(r"^(\d+)\s*[-–]\s*(\d+)$")
_CELL_NONRESEARCH_TITLE = re.compile(r"^\s*(?:chem at 10\b|meet the editor|an interview with|q&a\b)", re.I)


def page_span(page: str | None) -> int | None:
    """Number of printed pages of a Crossref page range ('1090-1095' -> 6); None when absent / an article number."""
    m = _PAGE_RE.match((page or "").strip())
    return int(m.group(2)) - int(m.group(1)) + 1 if m else None


def journal_rule_reason(journal_id: str, publisher: str, doi: str, title: str | None,
                        cr_abstract: str | None, cr_page: str | None, have_crossref: bool,
                        feed_description: str | None = None) -> str | None:
    """Journal-specific 'research content only' rules. None = keep. Cheap and stateless (re-evaluated every run)."""
    if journal_id == "nature" and not _NATURE_RESEARCH_DOI.match(doi or ""):
        return "nature non-research (not s41586)"
    if publisher == "cell" and (
            _CELL_NONRESEARCH_TITLE.match(title or "") or (feed_description or "").lower().startswith("in an interview")):
        return "cell non-research (interview/editorial)"
    if publisher == "aaas":
        if _SCIENCE_NONRESEARCH_TITLE.match(title or ""):
            return "science non-research title"
        if not have_crossref:
            return "science: no Crossref record yet (undetermined)"
        if len((cr_abstract or "").strip()) < SCIENCE_MIN_ABSTRACT:
            return "science non-research (no full abstract: news/perspective/editorial)"
        span = page_span(cr_page)
        if span is not None and span < SCIENCE_MIN_PAGES:
            return f"science non-research ({span}-page item)"
    return None
