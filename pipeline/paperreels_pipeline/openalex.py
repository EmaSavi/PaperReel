"""OpenAlex: recent works of a source, abstract reconstruction, field/topic extraction."""
from __future__ import annotations

from urllib.parse import quote

from .dois import normalize_doi
from .http import HttpClient, Response
from .models import Work

BASE = "https://api.openalex.org"
SELECT = (
    "id,doi,title,display_name,publication_date,abstract_inverted_index,authorships,"
    "topics,keywords,primary_topic,primary_location"
)


def reconstruct_abstract(inv: dict | None) -> str | None:
    """Rebuild text from OpenAlex abstract_inverted_index ({word: [positions]})."""
    if not inv or not isinstance(inv, dict):
        return None
    slots: dict[int, str] = {}
    for word, positions in inv.items():
        for pos in positions or []:
            if isinstance(pos, int):
                slots[pos] = word
    if not slots:
        return None
    return " ".join(slots[i] for i in sorted(slots)).strip() or None


def _name(d) -> str | None:
    return d.get("display_name") if isinstance(d, dict) else None


def parse_work(d: dict) -> Work:
    d = d or {}
    pt = d.get("primary_topic") or {}
    authors = [
        n for a in (d.get("authorships") or []) if (n := _name((a or {}).get("author")))
    ]
    topics = [n for t in (d.get("topics") or []) if (n := _name(t))]
    keywords = [n for k in (d.get("keywords") or []) if (n := _name(k))]
    loc = d.get("primary_location") or {}
    return Work(
        source="openalex",
        doi=normalize_doi(d.get("doi")),
        title=d.get("title") or d.get("display_name"),
        date=d.get("publication_date"),
        authors=authors,
        abstract=reconstruct_abstract(d.get("abstract_inverted_index")),
        url=loc.get("landing_page_url") if isinstance(loc, dict) else None,
        topics=topics,
        keywords=keywords,
        primary_field=_name(pt.get("field")),
        primary_subfield=_name(pt.get("subfield")),
    )


def short_id(openalex_id: str | None) -> str | None:
    """'https://openalex.org/S123' -> 'S123'."""
    if not openalex_id:
        return None
    return openalex_id.rstrip("/").rsplit("/", 1)[-1]


def resolve_source_id(client: HttpClient, issns: list[str]) -> tuple[str | None, str | None]:
    """Look a source up by ISSN (cached by the client). Returns (source_id, error)."""
    err = None
    for issn in issns:
        r = client.get(f"{BASE}/sources/issn:{issn}", headers={"Accept": "application/json"})
        if r.ok:
            try:
                sid = short_id(r.json().get("id"))
                if sid:
                    return sid, None
            except ValueError:
                err = "invalid JSON"
        else:
            err = f"HTTP {r.status or 0} {r.error or ''}".strip()
    return None, err or "no ISSN"


def fetch_recent_works(
    client: HttpClient, source_id: str, since_date: str, per_page: int = 20
) -> tuple[list[Work], Response]:
    flt = f"primary_location.source.id:{source_id},from_publication_date:{since_date}"
    url = (
        f"{BASE}/works?filter={quote(flt, safe=':,')}&sort=publication_date:desc"
        f"&per-page={int(per_page)}&select={SELECT}"
    )
    r = client.get(url, headers={"Accept": "application/json"})
    if not r.ok:
        return [], r
    try:
        results = r.json().get("results") or []
    except ValueError:
        return [], r
    return [parse_work(w) for w in results], r


def fetch_by_dois(client: HttpClient, dois: list[str], batch: int = 50) -> tuple[dict[str, Work], str | None]:
    """OpenAlex works for a list of DOIs (filter=doi:a|b|c). Returns ({doi: Work}, error)."""
    found: dict[str, Work] = {}
    dois = [d for d in dict.fromkeys(dois) if d and "|" not in d and "," not in d]
    for i in range(0, len(dois), batch):
        chunk = dois[i:i + batch]
        flt = "|".join(quote(d, safe="/()-._~:") for d in chunk)
        url = f"{BASE}/works?filter=doi:{flt}&per-page={batch}&select={SELECT}"
        r = client.get(url, headers={"Accept": "application/json"})
        if not r.ok:
            return found, f"HTTP {r.status or 0} {r.error or ''}".strip()
        try:
            results = r.json().get("results") or []
        except ValueError:
            return found, "invalid JSON"
        for w in results:
            work = parse_work(w)
            if work.doi:
                found[work.doi] = work
    return found, None
