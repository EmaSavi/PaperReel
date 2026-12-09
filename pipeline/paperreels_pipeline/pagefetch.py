"""Landing-page fetch (only for page_fetch publishers: nature.com, science.org). Never bypasses bot walls."""
from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from urllib.parse import unquote, urljoin

from bs4 import BeautifulSoup

from .http import HttpClient
from .pagemeta import parse_page

ALLOWED_DOI_PREFIXES = ("10.1038/", "10.1126/")  # Springer Nature (nature.com), AAAS (science.org)
_FIG_RANK = [re.compile(p, re.I) for p in (r"_Fig1_HTML", r"_Figa_HTML", r"_Fig\d*_HTML", r"MediaObjects/")]


@dataclass
class PageInfo:
    doi: str
    ok: bool = False
    blocked: bool = False
    og_image: str | None = None
    twitter_image: str | None = None
    figure_imgs: list[str] = field(default_factory=list)
    abstract: str | None = None
    subjects: list[str] = field(default_factory=list)
    error: str | None = None
    transient: bool = False  # transport failure: worth retrying later


_ART_DOI = re.compile(r"art%3A(10\.\d{4,9}%2F[^/?#]+)", re.I)


def foreign_figure(url: str | None, doi: str) -> bool:
    """A Springer Nature image of ANOTHER article (related-article thumbnails on the page): its URL names the
    article as `art%3A<doi>`; images that name no article are not judged."""
    m = _ART_DOI.search(url or "")
    return bool(m) and unquote(m.group(1)).lower() != doi.lower()


def figure_images(html_text: str, base_url: str | None, doi: str | None = None) -> list[str]:
    """Image URLs inside the article, best first (Springer Nature Fig1/Figa HTML renditions first).
    With `doi`, images of other articles (related-content thumbnails) are left out."""
    soup = BeautifulSoup(html_text, "html.parser")
    urls: list[str] = []

    def add(u):
        if u and not u.startswith("data:"):
            u = urljoin(base_url, u.strip().split(" ")[0]) if base_url else u
            if doi and foreign_figure(u, doi):
                return
            if u not in urls:
                urls.append(u)

    for fig in soup.find_all("figure"):
        for src in fig.find_all("source"):
            add((src.get("srcset") or "").split(",")[0])
        for img in fig.find_all("img"):
            add(img.get("src") or img.get("data-src"))
    for img in soup.find_all("img"):
        s = img.get("src") or img.get("data-src") or ""
        if "media.springernature.com" in s and "MediaObjects" in s:
            add(s)
    ranked = []
    for u in urls:
        r = next((i for i, rx in enumerate(_FIG_RANK) if rx.search(u)), len(_FIG_RANK))
        ranked.append((r, urls.index(u), u))
    return [u for _, _, u in sorted(ranked)]


def _subjects(html_text: str, meta_subjects: list[str]) -> list[str]:
    """nature.com subject terms: dc.subject metas plus /subjects/<slug> links (deduplicated, order kept)."""
    out = list(dict.fromkeys(s.strip() for s in meta_subjects if s and s.strip()))
    if not out:
        soup = BeautifulSoup(html_text, "html.parser")
        for a in soup.find_all("a", href=re.compile(r"/subjects/[a-z0-9-]+")):
            t = " ".join(a.get_text().split())
            if t and t not in out:
                out.append(t)
    return out[:12]


def parse_page_info(doi: str, status: int, headers: dict, text: str, final_url: str | None) -> PageInfo:
    pm = parse_page(doi, status, headers, text, final_url)
    if pm.blocked:
        return PageInfo(doi, blocked=True, error=pm.block_reason)
    if pm.error:
        return PageInfo(doi, error=pm.error)
    return PageInfo(
        doi, ok=True, og_image=pm.og_image, twitter_image=pm.twitter_image,
        figure_imgs=figure_images(text, final_url, doi),
        abstract=pm.dc_description or pm.citation_abstract,
        subjects=_subjects(text, pm.subjects),
    )


def fetch_page(client: HttpClient, doi: str) -> PageInfo:
    if not doi.startswith(ALLOWED_DOI_PREFIXES):
        return PageInfo(doi, error="page fetch not allowed for this publisher")
    r = client.get(f"https://doi.org/{doi}", headers={"Accept": "text/html,application/xhtml+xml"}, max_bytes=900_000)
    if r.status == 0:
        return PageInfo(doi, error=r.error or "request failed", transient=True)
    return parse_page_info(doi, r.status, r.headers, r.text, r.url)


# ---- attempts state ({doi: iso_ts}) -------------------------------------------------
def load_attempts(path) -> dict[str, str]:
    from .store import long_path
    try:
        with open(long_path(path), "r", encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def save_attempts(path, attempts: dict[str, str]) -> None:
    from .store import atomic_write_text
    atomic_write_text(path, json.dumps(dict(sorted(attempts.items())), indent=1) + "\n")
