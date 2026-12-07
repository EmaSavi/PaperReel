"""ChemRxiv public API (Cambridge Open Engage) -> normalized Works."""
from __future__ import annotations

import re
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from .dois import normalize_doi
from .http import HttpClient, Response
from .models import ImageCandidate, Work
from .pagemeta import detect_bot_wall

IMAGE_KEY_HINTS = ("image", "graphic", "thumbnail", "preview", "figure", "toc", "cover")
IMAGE_EXT_RE = re.compile(r"\.(?:png|jpe?g|gif|webp|svg|avif)(?:\?|$)", re.I)


def with_limit(api_url: str, limit: int) -> str:
    p = urlparse(api_url)
    q = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if k != "limit"]
    q.append(("limit", str(limit)))
    return urlunparse(p._replace(query=urlencode(q)))


def find_image_fields(obj, path: str = "") -> list[ImageCandidate]:
    """Walk an item and collect any URL-like string under an image-ish key (or with an image extension)."""
    out: list[ImageCandidate] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            out += find_image_fields(v, f"{path}.{k}" if path else str(k))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            out += find_image_fields(v, f"{path}[]")
    elif isinstance(obj, str) and obj.startswith(("http://", "https://")):
        low = path.lower()
        if IMAGE_EXT_RE.search(obj) or any(h in low for h in IMAGE_KEY_HINTS):
            out.append(ImageCandidate(obj, f"api:{path}"))
    return out


def parse_item(item: dict) -> Work:
    item = item or {}
    authors = []
    for a in item.get("authors") or []:
        if isinstance(a, dict):
            n = " ".join(x for x in (a.get("firstName"), a.get("lastName")) if x)
            if n:
                authors.append(n)
    cats = [c.get("name") for c in item.get("categories") or [] if isinstance(c, dict) and c.get("name")]
    kws = [k for k in item.get("keywords") or [] if isinstance(k, str)]
    imgs, seen = [], set()
    for c in find_image_fields(item):
        if c.url not in seen:
            seen.add(c.url)
            imgs.append(c)
    return Work(
        source="chemrxiv",
        doi=normalize_doi(item.get("doi")),
        title=item.get("title"),
        date=(item.get("publishedDate") or item.get("statusDate") or "")[:10] or None,
        authors=authors,
        abstract=(item.get("abstract") or "").strip() or None,
        url=(f"https://chemrxiv.org/engage/chemrxiv/article-details/{item['id']}" if item.get("id") else None),
        topics=cats,
        keywords=kws,
        images=imgs,
    )


def parse_response(data: dict) -> list[Work]:
    hits = data.get("itemHits") or data.get("items") or []
    return [parse_item(h.get("item", h) if isinstance(h, dict) else {}) for h in hits]


def fetch_items(client: HttpClient, api_url: str, limit: int = 20) -> tuple[list[Work], Response, str | None]:
    """Returns (works, response, bot_wall_reason)."""
    r = client.get(with_limit(api_url, limit), headers={"Accept": "application/json"})
    if r.status == 0:
        return [], r, None
    wall = detect_bot_wall(r.status, r.headers, r.text) if not r.ok else None
    if not r.ok:
        return [], r, wall
    try:
        return parse_response(r.json()), r, None
    except ValueError:
        return [], r, detect_bot_wall(r.status, r.headers, r.text) or None
