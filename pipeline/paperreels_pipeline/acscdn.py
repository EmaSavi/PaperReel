"""ACS table-of-contents graphics straight from ACS's image CDN, for papers the ASAP feed never listed.

The ASAP feed is rebuilt once a day and only lists that day's papers, so papers first seen through Crossref (and
every paper of the days before the hourly runs) have no image. ACS serves article images unsigned at
    https://acs.silverchair-cdn.com/acs/content_public/journal/<code>/pap/<doi, "/"->"_">/1/<stem><n>_<NNNN>.<png|svg>
where <stem><n> follows from the DOI for JACS (ja6c17724), Org. Lett. (ol6c04234) and ACS Cent. Sci. (oc6c01317),
and the graphic is the highest-numbered image (figures, schemes and the TOC graphic are numbered 0001.. in one
sequence, each a PNG or an SVG). Only image files are requested (no article pages); missing numbers answer 403.
"""
from __future__ import annotations

import re

from .http import HttpClient

CDN = "https://acs.silverchair-cdn.com/acs/content_public/journal/"
JOURNALS = {"jacs": ("jacsat", "ja"), "orglett": ("orlef7", "ol"), "acscentsci": ("acscii", "oc")}
MAX_IMAGES = 30
_NUM = re.compile(r"\.(\d{1,2}c\d{4,6})$")


def image_base(journal: str, doi: str) -> str | None:
    """URL prefix up to `_` before the image number, or None when the journal or DOI does not fit the scheme."""
    spec = JOURNALS.get(journal)
    m = _NUM.search(doi)
    if not spec or not m:
        return None
    code, stem = spec
    return f"{CDN}{code}/pap/{doi.replace('/', '_', 1)}/1/{stem}{m.group(1)}_"


def _exists(client: HttpClient, url: str) -> bool | None:
    """True / False, None on a transport or server error (try again later)."""
    r = client.get(url, max_bytes=2048, use_cache=False)
    if r.status == 0 or r.status >= 500 or r.status == 429:
        return None
    return r.ok


def toc_image(client: HttpClient, journal: str, doi: str) -> tuple[str | None, bool]:
    """(TOC graphic URL or None, transient failure?)."""
    base = image_base(journal, doi)
    if not base:
        return None, False
    last = None
    for k in range(1, MAX_IMAGES + 1):
        found = None
        for ext in ("png", "svg"):
            ok = _exists(client, f"{base}{k:04d}.{ext}")
            if ok is None:
                return None, True
            if ok:
                found = f"{base}{k:04d}.{ext}"
                break
        if not found:
            break
        last = found
    return last, False
