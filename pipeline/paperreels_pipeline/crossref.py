"""Crossref: recent works by ISSN or DOI prefix; JATS abstract cleanup."""
from __future__ import annotations

import datetime as dt
import html
import re
import time

from .dois import normalize_doi
from .http import HttpClient, Response
from .models import Work

BASE = "https://api.crossref.org"
_TITLE_ABSTRACT_RE = re.compile(r"<(?:jats:)?title[^>]*>\s*abstract\s*</(?:jats:)?title>", re.I)
_TAG_RE = re.compile(r"<[^>]+>")


def strip_jats(text: str | None) -> str | None:
    if not text:
        return None
    t = _TITLE_ABSTRACT_RE.sub(" ", text)
    t = _TAG_RE.sub(" ", t)
    t = html.unescape(t)
    t = re.sub(r"\s+", " ", t).strip()
    t = re.sub(r"\s+([.,;:)])", r"\1", t)
    t = re.sub(r"^abstract[:.\s]+", "", t, flags=re.I)
    return t or None


def _date(item: dict) -> str | None:
    for key in ("published", "published-online", "published-print", "issued", "created"):
        parts = ((item.get(key) or {}).get("date-parts") or [[]])[0]
        if parts and parts[0]:
            return "-".join(f"{int(p):02d}" if i else str(p) for i, p in enumerate(parts))
    return None


def _full_date(item: dict, key: str) -> str | None:
    parts = ((item.get(key) or {}).get("date-parts") or [[]])[0]
    if parts and len(parts) >= 3 and all(parts[:3]):
        return f"{int(parts[0]):04d}-{int(parts[1]):02d}-{int(parts[2]):02d}"
    return None


def parse_item(item: dict) -> Work:
    item = item or {}
    authors = []
    for a in item.get("author") or []:
        n = " ".join(x for x in (a.get("given"), a.get("family")) if x) or a.get("name")
        if n:
            authors.append(n)
    title = (item.get("title") or [None])[0]
    return Work(
        source="crossref",
        doi=normalize_doi(item.get("DOI")),
        title=title,
        date=_date(item),
        authors=authors,
        abstract=strip_jats(item.get("abstract")),
        url=item.get("URL"),
        has_link=bool(item.get("link")),
        type=item.get("type"),
        # preprints: `posted` is the posting date (ChemRxiv); articles: published-online
        online_date=_full_date(item, "posted") or _full_date(item, "published-online"),
        page=item.get("page"),
        created=(item.get("created") or {}).get("date-time"),
        ts=(item.get("created") or {}).get("date-time"),
    )


def _fetch(client: HttpClient, url: str) -> tuple[list[Work], Response]:
    r = client.get(url, headers={"Accept": "application/json"})
    if not r.ok:
        return [], r
    try:
        items = (r.json().get("message") or {}).get("items") or []
    except ValueError:
        return [], r
    return [parse_item(i) for i in items], r


def fetch_recent_by_issn(client: HttpClient, issn: str, rows: int = 20) -> tuple[list[Work], Response]:
    return _fetch(client, f"{BASE}/journals/{issn}/works?sort=published&order=desc&rows={int(rows)}")


def fetch_recent_by_prefix(client: HttpClient, prefix: str, rows: int = 20) -> tuple[list[Work], Response]:
    return _fetch(client, f"{BASE}/prefixes/{prefix}/works?sort=published&order=desc&rows={int(rows)}")


SELECT = "DOI,title,type,author,abstract,created,published-online,posted,page,URL"


def fetch_indexed_since(
    client: HttpClient, since_date: str, *, issn: str | None = None, prefix: str | None = None,
    work_type: str = "journal-article", rows: int = 100, max_pages: int = 40, created_slack_days: int = 7,
    deadline_s: float | None = None,
) -> tuple[list[Work], str | None]:
    """Works (of an ISSN or a DOI prefix) indexed by Crossref since `since_date`, via deep paging.
    Returns (works, error). A mid-way failure returns what was read plus the error."""
    from urllib.parse import quote

    base = f"{BASE}/journals/{issn}/works" if issn else f"{BASE}/prefixes/{prefix}/works"
    # from-index-date alone also returns old records that were merely re-indexed (thousands for ACS);
    # from-created-date keeps only DOIs registered recently (a few days before the window start).
    created_from = (dt.date.fromisoformat(since_date) - dt.timedelta(days=created_slack_days)).isoformat()
    flt = f"from-index-date:{since_date},from-created-date:{created_from},type:{work_type}"
    works: list[Work] = []
    cursor = "*"
    t_end = time.monotonic() + deadline_s if deadline_s else None
    for _ in range(max_pages):
        if t_end is not None and time.monotonic() > t_end:
            return works, f"partial: time budget {int(deadline_s)}s reached"
        url = f"{base}?filter={flt}&rows={int(rows)}&select={SELECT}&cursor={quote(cursor, safe='*')}"
        r = client.get(url, headers={"Accept": "application/json"})
        if not r.ok:
            return works, f"HTTP {r.status or 0} {r.error or ''}".strip()
        try:
            msg = r.json().get("message") or {}
        except ValueError:
            return works, "invalid JSON"
        items = msg.get("items") or []
        works += [parse_item(i) for i in items]
        nxt = msg.get("next-cursor")
        if len(items) < rows or not nxt:
            return works, None
        cursor = nxt
    return works, f"partial: page cap {max_pages} reached"


def fetch_by_dois(client: HttpClient, dois: list[str], batch: int = 40) -> tuple[dict[str, Work], str | None]:
    """Crossref records for specific DOIs (feed items that the date-window query did not return).
    `filter=doi:a,doi:b` is an OR over DOIs. Returns ({doi: Work}, error)."""
    from urllib.parse import quote

    found: dict[str, Work] = {}
    dois = [d for d in dict.fromkeys(dois) if d and "," not in d]
    for i in range(0, len(dois), batch):
        chunk = dois[i:i + batch]
        flt = ",".join("doi:" + quote(d, safe="/()-._~:") for d in chunk)
        r = client.get(f"{BASE}/works?filter={flt}&rows={batch}&select={SELECT}", headers={"Accept": "application/json"})
        if not r.ok:
            return found, f"HTTP {r.status or 0} {r.error or ''}".strip()
        try:
            items = (r.json().get("message") or {}).get("items") or []
        except ValueError:
            return found, "invalid JSON"
        for it in items:
            w = parse_item(it)
            if w.doi:
                found[w.doi] = w
    return found, None
