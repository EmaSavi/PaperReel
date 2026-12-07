"""RSS/Atom parsing: DOI, metadata, description text and ALL image candidates with origin."""
from __future__ import annotations

import calendar
import datetime as dt
from dataclasses import dataclass, field
from urllib.parse import urljoin

import feedparser
from bs4 import BeautifulSoup

from .dois import extract_doi, normalize_doi
from .http import HttpClient, Response
from .models import ImageCandidate, Work
from .pagemeta import detect_bot_wall

FEED_ACCEPT = "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5"
_DOI_FIELDS = ("prism_doi", "dc_identifier", "prism_url", "dc_source")


@dataclass
class FeedParse:
    items: list[Work] = field(default_factory=list)
    bot_wall: bool = False
    block_reason: str | None = None
    title: str | None = None
    parse_error: str | None = None


def html_to_text(html_text: str | None) -> str:
    if not html_text:
        return ""
    soup = BeautifulSoup(html_text, "html.parser")
    for t in soup(["script", "style"]):
        t.decompose()
    return " ".join(soup.get_text(" ").split())


def _abs(url: str | None, base: str | None) -> str | None:
    if not url or url.startswith("data:"):
        return None
    url = url.strip()
    return urljoin(base, url) if base else url


def _tiny(img) -> bool:
    for attr in ("width", "height"):
        v = (img.get(attr) or "").strip().rstrip("px")
        if v.isdigit() and int(v) <= 2:
            return True
    return False


def extract_images(entry: dict, base_url: str | None) -> list[ImageCandidate]:
    """All image candidates of a feedparser entry, deduplicated by URL (first origin wins)."""
    found: list[ImageCandidate] = []

    def add(url, origin):
        u = _abs(url, base_url)
        if u and all(c.url != u for c in found):
            found.append(ImageCandidate(u, origin))

    for m in entry.get("media_content") or []:
        mtype = (m.get("type") or "").lower()
        medium = (m.get("medium") or "").lower()
        url = m.get("url")
        if medium == "image" or mtype.startswith("image/") or (not mtype and not medium):
            add(url, "media:content")
    for m in entry.get("media_thumbnail") or []:
        add(m.get("url"), "media:thumbnail")
    for link in entry.get("links") or []:
        if link.get("rel") == "enclosure" and (link.get("type") or "").lower().startswith("image/"):
            add(link.get("href"), "enclosure")
    for enc in entry.get("enclosures") or []:
        if (enc.get("type") or "").lower().startswith("image/"):
            add(enc.get("href"), "enclosure")

    def scan(html_text, origin):
        if not html_text or "<img" not in html_text.lower():
            return
        for img in BeautifulSoup(html_text, "html.parser").find_all("img"):
            if not _tiny(img):
                add(img.get("src") or img.get("data-src"), origin)

    scan(entry.get("summary"), "summary_img")
    for c in entry.get("content") or []:
        scan(c.get("value"), "content_img")
    return found


def entry_doi(entry: dict) -> str | None:
    explicit = [entry.get(k) for k in _DOI_FIELDS]
    urls = [entry.get("id"), entry.get("link")] + [l.get("href") for l in entry.get("links") or []]
    # explicit DOI fields first (any string with a DOI), then URL patterns
    for v in explicit:
        d = normalize_doi(v) if isinstance(v, str) else None
        if d:
            return d
    return extract_doi(*[u for u in urls if isinstance(u, str)])


def _date(entry: dict) -> str | None:
    for k in ("published_parsed", "updated_parsed"):
        t = entry.get(k)
        if t:
            try:
                return dt.datetime.fromtimestamp(calendar.timegm(t), dt.timezone.utc).date().isoformat()
            except (ValueError, OverflowError, OSError):
                pass
    return None


def _ts(entry: dict) -> str | None:
    for k in ("published_parsed", "updated_parsed"):
        t = entry.get(k)
        if t:
            try:
                return dt.datetime.fromtimestamp(calendar.timegm(t), dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            except (ValueError, OverflowError, OSError):
                pass
    return None


def parse_entry(entry: dict, feed_link: str | None = None) -> Work:
    link = entry.get("link")
    base = link or feed_link
    texts = [html_to_text(entry.get("summary"))] + [html_to_text(c.get("value")) for c in entry.get("content") or []]
    desc = max(texts, key=len) if texts else ""
    authors = [a.get("name") for a in entry.get("authors") or [] if a.get("name")]
    if not authors and entry.get("author"):
        authors = [entry["author"]]
    return Work(
        source="rss",
        doi=entry_doi(entry),
        title=html_to_text(entry.get("title")) or None,
        date=_date(entry),
        authors=authors,
        description=desc or None,
        url=link,
        images=extract_images(entry, base),
        ts=_ts(entry),
    )


def parse_feed(content: bytes | str, base_url: str | None = None, status: int = 200, headers: dict | None = None) -> FeedParse:
    if isinstance(content, str):
        content = content.encode("utf-8")
    d = feedparser.parse(content)
    fp = FeedParse(title=(d.feed.get("title") if d.feed else None))
    feed_link = (d.feed.get("link") if d.feed else None) or base_url
    fp.items = [parse_entry(e, feed_link) for e in d.entries]
    if not fp.items:
        reason = detect_bot_wall(status, headers, content[:200_000].decode("utf-8", "replace"))
        if reason:
            fp.bot_wall, fp.block_reason = True, reason
        elif d.get("bozo"):
            fp.parse_error = str(d.get("bozo_exception"))[:200]
    return fp


def fetch_feed(client: HttpClient, url: str) -> tuple[Response, FeedParse]:
    r = client.get(url, headers={"Accept": FEED_ACCEPT})
    if r.status == 0:
        return r, FeedParse(parse_error=r.error)
    fp = parse_feed(r.body, r.url, r.status, r.headers)
    if not fp.items and not fp.bot_wall and r.status >= 400:
        fp.bot_wall = detect_bot_wall(r.status, r.headers, r.text) is not None
    return r, fp
