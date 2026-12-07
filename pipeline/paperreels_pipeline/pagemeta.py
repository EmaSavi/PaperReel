"""Landing-page metadata via https://doi.org/<doi>. Bot walls are reported, never bypassed."""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from .http import HttpClient

BLOCK_STATUSES = {403, 429, 503}
TITLE_MARKERS = ("just a moment", "attention required", "access denied", "are you a robot",
                 "verify you are human", "security check", "pardon our interruption")
BODY_MARKERS = (
    "enable javascript and cookies", "cf-chl", "challenge-platform", "captcha", "cf-browser-verification",
    "checking your browser", "verify you are human", "px-captcha", "datadome", "_incapsula_", "request unsuccessful",
    "antiharvest", "confirm this browser is allowed",  # orgsyn.org
)
SMALL_PAGE = 60_000  # body markers only count on small pages (real article pages are large)


def detect_bot_wall(status: int, headers: dict | None, text: str | None) -> str | None:
    """Return a reason string if the response looks like a bot wall / challenge, else None."""
    headers = {k.lower(): v for k, v in (headers or {}).items()}
    if headers.get("cf-mitigated"):
        return f"cf-mitigated: {headers['cf-mitigated']}"
    low = (text or "").lower()
    m = re.search(r"<title[^>]*>(.*?)</title>", low, re.S)
    title = m.group(1).strip() if m else ""
    for t in TITLE_MARKERS:
        if t in title:
            return f"title marker: {t}"
    if status in BLOCK_STATUSES:
        return f"HTTP {status}"
    if len(low) < SMALL_PAGE:
        for b in BODY_MARKERS:
            if b in low:
                return f"body marker: {b}"
    return None


@dataclass
class PageMeta:
    doi: str
    status: int = 0
    final_url: str | None = None
    blocked: bool = False
    block_reason: str | None = None
    og_image: str | None = None
    twitter_image: str | None = None
    citation_abstract: str | None = None
    dc_description: str | None = None
    og_description: str | None = None
    subjects: list[str] = field(default_factory=list)  # dc.subject (nature.com subject terms)
    citation_tags: list[str] = field(default_factory=list)
    error: str | None = None

    def to_dict(self) -> dict:
        d = asdict(self)
        for k in ("citation_abstract", "dc_description", "og_description"):  # keep results.json small
            if d[k]:
                d[k] = d[k][:400]
        return d


def parse_meta(html_text: str, base_url: str | None = None) -> dict:
    soup = BeautifulSoup(html_text, "html.parser")
    metas: dict[str, list[str]] = {}
    for m in soup.find_all("meta"):
        key = (m.get("property") or m.get("name") or "").strip().lower()
        val = m.get("content")
        if key and val is not None:
            metas.setdefault(key, []).append(val.strip())

    def first(*keys):
        for k in keys:
            for v in metas.get(k, []):
                if v:
                    return v
        return None

    def absolute(u):
        return urljoin(base_url, u) if (u and base_url) else u

    return {
        "og_image": absolute(first("og:image", "og:image:url", "og:image:secure_url")),
        "twitter_image": absolute(first("twitter:image", "twitter:image:src")),
        "citation_abstract": first("citation_abstract"),
        "dc_description": first("dc.description", "dcterms.description"),
        "og_description": first("og:description"),
        "subjects": [v for k in ("dc.subject", "citation_keywords") for v in metas.get(k, []) if v][:12],
        "citation_tags": sorted(k for k in metas if k.startswith("citation_")),
    }


def parse_page(doi: str, status: int, headers: dict, text: str, final_url: str | None) -> PageMeta:
    pm = PageMeta(doi=doi, status=status, final_url=final_url)
    reason = detect_bot_wall(status, headers, text)
    if reason:
        pm.blocked, pm.block_reason = True, reason
        return pm
    if status >= 400:
        pm.error = f"HTTP {status}"
        return pm
    for k, v in parse_meta(text, final_url).items():
        setattr(pm, k, v)
    return pm


def fetch_page_meta(client: HttpClient, doi: str) -> PageMeta:
    r = client.get(
        f"https://doi.org/{doi}",
        headers={"Accept": "text/html,application/xhtml+xml"},
        max_bytes=600_000,
    )
    if r.status == 0:
        return PageMeta(doi=doi, error=r.error or "request failed")
    return parse_page(doi, r.status, r.headers, r.text, r.url)
