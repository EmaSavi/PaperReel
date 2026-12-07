"""DOI normalization and extraction from URLs / identifier strings."""
from __future__ import annotations

import re
from urllib.parse import parse_qs, unquote, urlparse

DOI_RE = re.compile(r"10\.\d{4,9}/[^\s\"'<>?#]+", re.IGNORECASE)
_RSC_PATH_RE = re.compile(
    r"/(?:en/content/)?(?:articlelanding|articlehtml|articlepdf|article)/\d{4}/[a-z0-9]+/([a-z0-9]+)",
    re.IGNORECASE,
)


def _clean(doi: str) -> str:
    doi = doi.strip().rstrip(".,;:")
    # drop an unbalanced trailing ")"
    while doi.endswith(")") and doi.count(")") > doi.count("("):
        doi = doi[:-1]
    return doi.lower()


def normalize_doi(value: str | None) -> str | None:
    """'https://doi.org/10.1021/ABC', 'doi:10.1021/abc' -> '10.1021/abc'. None if no DOI inside."""
    if not value:
        return None
    m = DOI_RE.search(unquote(str(value)))
    return _clean(m.group(0)) if m else None


def doi_from_url(url: str | None) -> str | None:
    """Derive a DOI from a publisher URL. Returns None when the URL does not encode one."""
    if not url:
        return None
    try:
        p = urlparse(url.strip())
    except ValueError:
        return None
    host = (p.hostname or "").lower()
    path = unquote(p.path or "")

    # ?DOI=... (xlink.rsc.org, some resolvers)
    q = {k.lower(): v for k, v in parse_qs(p.query).items()}
    if "doi" in q:
        d = normalize_doi(q["doi"][0])
        if not d and host.endswith("rsc.org") and re.fullmatch(r"[A-Za-z0-9]+", q["doi"][0]):
            d = "10.1039/" + q["doi"][0].lower()  # xlink.rsc.org/?DOI=D5SC01234A
        if d:
            return d

    if host.endswith("nature.com"):
        m = re.match(r"/articles/([A-Za-z0-9\-_.]+)", path)
        if m:
            return _clean("10.1038/" + m.group(1))

    if host.endswith("rsc.org"):
        m = _RSC_PATH_RE.search(path)
        if m:
            return _clean("10.1039/" + m.group(1))

    # doi.org, pubs.acs.org/doi/..., onlinelibrary.wiley.com/doi/..., science.org/doi/...
    if host.endswith("doi.org") or "/doi/" in path:
        d = normalize_doi(path)
        if d:
            return d
    return None


def extract_doi(*candidates: str | None) -> str | None:
    """First DOI found among explicit-DOI strings or URLs, in the given order."""
    for c in candidates:
        if not c:
            continue
        d = doi_from_url(c) if c.lower().startswith(("http://", "https://")) else None
        d = d or normalize_doi(c)
        if d:
            return d
    return None
