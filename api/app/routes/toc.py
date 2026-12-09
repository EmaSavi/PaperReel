"""Live graphical-abstract lookup for papers the pipeline has not found an image for yet.

The reader's browser asks for one paper at a time (the card on screen and the next one), so nothing is crawled in bulk.
Sources, in order:
  * ACS image CDN (JACS, Org. Lett., ACS Cent. Sci.): article images are public at
    acs.silverchair-cdn.com/acs/content_public/journal/<code>/pap/<doi>/1/<stem><n>_NNNN.png|svg and the TOC graphic is
    the highest-numbered one. Only image files are requested, a few bytes each (Range), never article pages.
  * PubMed Central open-access copy (every publisher): NCBI ID converter -> PMCID, then the article's file list in the
    AWS Open Data bucket `pmc-oa-opendata` (made for programmatic access) -> `<id>-ga.webp`.
Answers are cached: found for 30 days, not found for 6 hours (images and PMC deposits appear later).
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response

router = APIRouter(prefix="/api")

ACS_CDN = "https://acs.silverchair-cdn.com/acs/content_public/journal/"
ACS_JOURNALS = {"jacs": ("jacsat", "ja"), "orglett": ("orlef7", "ol"), "acscentsci": ("acscii", "oc")}
# JOC, ACS Catal.: file stem jo-2026-01992b (year, 5 digits, one unknown check character, found by trying 0-9a-z)
ACS_CHECKED = {"joc": ("joceah", "jo"), "acscatal": ("accacs", "cs")}
_CHECK_CHARS = "0123456789abcdefghijklmnopqrstuvwxyz"
_ACS_NUM2 = re.compile(r"\.(\d)c(\d{5})$")
ACS_MAX = 40
ACS_BATCH = 8
IDCONV = "https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/"
BUCKET = "https://pmc-oa-opendata.s3.amazonaws.com/"
FOUND_TTL = 30 * 86400
MISS_TTL = 6 * 3600
_DOI = re.compile(r"^10\.\d{4,9}/[-._;()/:a-z0-9]{1,200}$")
_ACS_NUM = re.compile(r"\.(\d{1,2}c\d{4,6})$")
_PMC_KEY = re.compile(r"<Key>(PMC\d+\.(\d+)/[A-Za-z0-9._-]+?-(ga|f1)\.(?:webp|jpe?g|png|gif))</Key>")
_lock = threading.Lock()
_pool = ThreadPoolExecutor(max_workers=16)


class Transient(Exception):
    """Upstream unreachable or overloaded: answer without caching."""


# ---- ACS ---------------------------------------------------------------------------------------------------------
def acs_base(journal: str, doi: str) -> str | None:
    spec, m = ACS_JOURNALS.get(journal), _ACS_NUM.search(doi)
    if not spec or not m:
        return None
    code, stem = spec
    return f"{ACS_CDN}{code}/pap/{doi.replace('/', '_', 1)}/1/{stem}{m.group(1)}_"


def acs_checked_base(client: httpx.Client, journal: str, doi: str) -> str | None:
    """`…/jo-2026-01992b_` for JOC / ACS Catal.: the check character is the one whose first image exists."""
    spec, m = ACS_CHECKED.get(journal), _ACS_NUM2.search(doi)
    if not spec or not m:
        return None
    code, stem = spec
    prefix = f"{ACS_CDN}{code}/pap/{doi.replace('/', '_', 1)}/1/{stem}-202{m.group(1)}-{m.group(2)}"
    urls = [f"{prefix}{c}_0001.{ext}" for c in _CHECK_CHARS for ext in ("png", "svg")]
    for u, ok in zip(urls, _pool.map(lambda u: _exists(client, u), urls)):
        if ok:
            return u[: -len("0001.png")]
    return None


def _exists(client: httpx.Client, url: str) -> bool:
    try:
        with client.stream("GET", url, headers={"Range": "bytes=0-0", "Accept": "image/*"}) as r:
            if r.status_code in (200, 206):
                return True
            if r.status_code == 429 or r.status_code >= 500:
                raise Transient(f"HTTP {r.status_code}")
            return False
    except httpx.HTTPError as e:
        raise Transient(type(e).__name__) from None


def acs_toc(client: httpx.Client, journal: str, doi: str) -> str | None:
    """Highest-numbered image of the article (png or svg), probing ACS_BATCH numbers at a time in parallel."""
    base = acs_base(journal, doi) if journal in ACS_JOURNALS else acs_checked_base(client, journal, doi)
    if not base:
        return None
    last = None
    for start in range(1, ACS_MAX + 1, ACS_BATCH):
        ks = range(start, min(start + ACS_BATCH, ACS_MAX + 1))
        urls = [(k, f"{base}{k:04d}.{ext}") for k in ks for ext in ("png", "svg")]
        hits = dict.fromkeys(ks)
        for (k, u), ok in zip(urls, _pool.map(lambda ku: _exists(client, ku[1]), urls)):
            if ok and (hits[k] is None or u.endswith(".png")):
                hits[k] = u
        for k in ks:
            if hits[k] is None:
                return last
            last = hits[k]
    return last


# ---- PMC ---------------------------------------------------------------------------------------------------------
def _get(client: httpx.Client, url: str, accept: str) -> httpx.Response:
    try:
        r = client.get(url, headers={"Accept": accept}, follow_redirects=True)
    except httpx.HTTPError as e:
        raise Transient(type(e).__name__) from None
    if r.status_code == 429 or r.status_code >= 500:
        raise Transient(f"HTTP {r.status_code}")
    return r


def pmc_graphical_abstract(listing_xml: str) -> str | None:
    best = None
    for m in _PMC_KEY.finditer(listing_xml):
        rank = (int(m.group(2)), m.group(3) == "ga")
        if best is None or rank > best[0]:
            best = (rank, m.group(1))
    return BUCKET + best[1] if best else None


def pmc_image(client: httpx.Client, doi: str) -> str | None:
    r = _get(client, IDCONV + "?" + urlencode({"tool": "paperreels", "format": "json", "ids": doi}), "application/json")
    if r.status_code != 200:
        return None
    try:
        pmcid = next((x.get("pmcid") for x in r.json().get("records", []) if x.get("pmcid")), None)
    except ValueError:
        return None
    if not pmcid:
        return None
    r = _get(client, BUCKET + "?" + urlencode({"list-type": "2", "prefix": pmcid + ".", "max-keys": "200"}), "application/xml")
    return pmc_graphical_abstract(r.text) if r.status_code == 200 else None


# ---- cache + route -----------------------------------------------------------------------------------------------
def _cache_path(directory: str, doi: str) -> Path:
    return Path(directory) / "toc" / (hashlib.sha256(doi.encode()).hexdigest() + ".json")


def _cached(directory: str, doi: str) -> tuple[bool, str | None]:
    try:
        d = json.loads(_cache_path(directory, doi).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False, None
    ttl = FOUND_TTL if d.get("url") else MISS_TTL
    return (time.time() - d.get("at", 0) < ttl), d.get("url")


def _store(directory: str, doi: str, url: str | None) -> None:
    p = _cache_path(directory, doi)
    try:
        with _lock:
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(".tmp")
            tmp.write_text(json.dumps({"url": url, "at": time.time()}), encoding="utf-8")
            tmp.replace(p)
    except OSError:
        pass


def resolve(client: httpx.Client, journal: str, doi: str) -> str | None:
    return acs_toc(client, journal, doi) or pmc_image(client, doi)


@router.get("/toc")
def toc(request: Request, doi: str = Query(..., max_length=240), journal: str = Query("", max_length=40)):
    doi = doi.strip().lower()
    if not _DOI.match(doi):
        raise HTTPException(400, "Invalid DOI")
    st = request.app.state
    fresh, url = _cached(st.settings.img_cache_dir, doi)
    if not fresh:
        try:
            with st.http_factory() as client:
                url = resolve(client, journal, doi)
        except Transient:
            return Response(json.dumps({"url": None}), media_type="application/json", headers={"Cache-Control": "no-store"})
        _store(st.settings.img_cache_dir, doi, url)
    age = 86400 if url else 3600
    return Response(json.dumps({"url": url}), media_type="application/json", headers={"Cache-Control": f"public, max-age={age}"})
