"""PubMed Central: graphical abstracts of open-access papers whose publisher pages are closed to automated requests.

Open-access RSC papers (all of Chem. Sci.) are deposited in PMC one to two weeks after publication. The NCBI ID
converter maps DOIs to PMCIDs; the PMC Open Access dataset on AWS Open Data (bucket `pmc-oa-opendata`, public, made
for programmatic access) lists each article's files, the graphical abstract among them (`<id>-ga.webp`). The image is
hotlinked from there like every other image. PMC's web pages are not read (they answer robots with a captcha).
"""
from __future__ import annotations

import re
from urllib.parse import urlencode

from .http import HttpClient

IDCONV = "https://www.ncbi.nlm.nih.gov/pmc/utils/idconv/v1.0/"
BUCKET = "https://pmc-oa-opendata.s3.amazonaws.com/"
BATCH = 200
_KEY = re.compile(r"<Key>(PMC\d+\.(\d+)/[A-Za-z0-9._-]+?-(ga|f1)\.(?:webp|jpe?g|png|gif))</Key>")


def pmcids(client: HttpClient, dois: list[str]) -> tuple[dict[str, str], str | None]:
    """DOI -> PMCID for the DOIs PMC has (the others are simply missing)."""
    out: dict[str, str] = {}
    for i in range(0, len(dois), BATCH):
        url = IDCONV + "?" + urlencode({"tool": "paperreels", "format": "json", "ids": ",".join(dois[i:i + BATCH])})
        r = client.get(url, use_cache=False)
        if not r.ok:
            return out, f"HTTP {r.status or r.error}"
        try:
            records = r.json().get("records", [])
        except ValueError:
            return out, "invalid JSON"
        for rec in records:
            if rec.get("pmcid") and rec.get("doi"):
                out[rec["doi"].lower()] = rec["pmcid"]
    return out, None


def graphical_abstract(listing_xml: str) -> str | None:
    """From an S3 listing of one article: the graphical abstract of the latest version, else its first figure."""
    best = None
    for m in _KEY.finditer(listing_xml):
        rank = (int(m.group(2)), m.group(3) == "ga")
        if best is None or rank > best[0]:
            best = (rank, m.group(1))
    return BUCKET + best[1] if best else None


def fetch_image(client: HttpClient, pmcid: str) -> tuple[str | None, bool]:
    """(image URL or None, transient failure?)."""
    r = client.get(BUCKET + "?" + urlencode({"list-type": "2", "prefix": pmcid + ".", "max-keys": "200"}), use_cache=False)
    if r.status == 0 or r.status >= 500 or r.status == 429:
        return None, True
    if not r.ok:
        return None, False
    return graphical_abstract(r.text), False
