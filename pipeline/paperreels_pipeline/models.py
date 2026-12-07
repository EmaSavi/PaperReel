"""Normalized record shared by every source (OpenAlex, Crossref, RSS, ChemRxiv)."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field


@dataclass
class ImageCandidate:
    url: str
    origin: str  # media:content | media:thumbnail | enclosure | summary_img | content_img | api:<key>


@dataclass
class Work:
    source: str
    doi: str | None = None
    title: str | None = None
    date: str | None = None
    authors: list[str] = field(default_factory=list)
    abstract: str | None = None  # a real abstract (OpenAlex / Crossref / API)
    description: str | None = None  # plain-text feed description (may be a teaser)
    url: str | None = None
    topics: list[str] = field(default_factory=list)
    keywords: list[str] = field(default_factory=list)
    primary_field: str | None = None
    primary_subfield: str | None = None
    has_link: bool = False  # Crossref: any `link` entry
    images: list[ImageCandidate] = field(default_factory=list)
    # ingest extras
    type: str | None = None  # Crossref work type
    online_date: str | None = None  # full YYYY-MM-DD of online publication (Crossref published-online)
    ts: str | None = None  # best ISO timestamp of the item's own date (feed pubDate / Crossref created)
    page: str | None = None  # Crossref page range / article number
    created: str | None = None  # Crossref `created` ISO timestamp

    def to_dict(self) -> dict:
        return asdict(self)
