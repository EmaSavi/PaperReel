"""Load the journal catalog (journals.yaml at the repo root)."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import yaml

# pipeline/paperreels_pipeline/config.py -> repo root is two levels above the package dir
REPO_ROOT = Path(__file__).resolve().parents[2]
PIPELINE_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_JOURNALS_PATH = REPO_ROOT / "journals.yaml"


@dataclass
class Journal:
    id: str
    name: str
    abbrev: str = ""
    publisher: str = ""
    issn_print: str | None = None
    issn_e: str | None = None
    openalex_source_id: str | None = None
    rss: list[str] = field(default_factory=list)
    accent: str | None = None
    scope: str = "all"
    default: bool = False
    api: str | None = None  # e.g. ChemRxiv public API
    crossref_prefix: str | None = None
    # Keep this journal's papers longer than the global retention (low-volume journals, e.g. Org. Synth.).
    archive_days: int | None = None
    extra: dict = field(default_factory=dict)

    def retention(self, default: int) -> int:
        return max(default, self.archive_days or 0)

    @property
    def issns(self) -> list[str]:
        """Electronic ISSN first, then print; null values dropped."""
        return [i for i in (self.issn_e, self.issn_print) if i]


_KNOWN = {
    "id", "name", "abbrev", "publisher", "issn_print", "issn_e", "openalex_source_id",
    "rss", "accent", "scope", "default", "api", "crossref_prefix", "archive_days",
}


def journal_from_dict(d: dict) -> Journal:
    kw = {k: d.get(k) for k in _KNOWN if k in d}
    kw["rss"] = [u for u in (d.get("rss") or []) if u]
    for k in ("issn_print", "issn_e", "openalex_source_id", "crossref_prefix"):
        if kw.get(k) is not None:
            kw[k] = str(kw[k])
    kw["default"] = bool(d.get("default", False))
    kw["abbrev"] = d.get("abbrev") or ""
    kw["publisher"] = d.get("publisher") or ""
    kw["scope"] = d.get("scope") or "all"
    if d.get("archive_days") is not None:
        kw["archive_days"] = int(d["archive_days"])
    kw["extra"] = {k: v for k, v in d.items() if k not in _KNOWN}
    return Journal(**kw)


def load_journals(path: str | Path | None = None) -> list[Journal]:
    p = Path(path) if path else DEFAULT_JOURNALS_PATH
    with open(p, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    return [journal_from_dict(d) for d in data.get("journals", [])]


@dataclass
class Publisher:
    id: str
    discovery: list[str] = field(default_factory=lambda: ["rss", "crossref"])
    image: str = "generated"  # rss | page | generated
    abstract: list[str] = field(default_factory=lambda: ["crossref", "openalex", "rss"])
    page_fetch: bool = False
    pmc_images: bool = False  # graphical abstracts of open-access papers from PubMed Central


def load_publishers(path: str | Path | None = None) -> dict[str, Publisher]:
    p = Path(path) if path else DEFAULT_JOURNALS_PATH
    with open(p, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    out = {}
    for pid, d in (data.get("publishers") or {}).items():
        d = d or {}
        out[pid] = Publisher(
            id=pid,
            discovery=list(d.get("discovery") or ["rss", "crossref"]),
            image=d.get("image") or "generated",
            abstract=list(d.get("abstract") or ["crossref", "openalex", "rss"]),
            page_fetch=bool(d.get("page_fetch", False)),
            pmc_images=bool(d.get("pmc_images", False)),
        )
    return out
