"""Pure selection logic: dates, images, abstracts."""
from __future__ import annotations

import datetime as dt
import re
from urllib.parse import urlparse

from .models import ImageCandidate

# ---------------------------------------------------------------- dates
def _parse_ts(value: str | None) -> dt.datetime | None:
    if not value:
        return None
    v = value.strip()
    try:
        if len(v) == 10:
            return dt.datetime.fromisoformat(v).replace(tzinfo=dt.timezone.utc)
        t = dt.datetime.fromisoformat(v.replace("Z", "+00:00"))
        return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)
    except ValueError:
        return None


def iso_z(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def choose_date(candidates: list[str | None], now: dt.datetime) -> tuple[str, str, bool]:
    """candidates = ordered date/timestamp strings (feed pubDate, Crossref published-online, Crossref created).
    The first one that is not in the future wins. All future/missing -> now. Returns (date, online_at, from_source)."""
    for c in candidates:
        t = _parse_ts(c)
        if t is None:
            continue
        if len(c.strip()) == 10:
            if t.date() > now.date():
                continue
        elif t > now:
            continue
        return t.date().isoformat(), iso_z(t), True
    return now.date().isoformat(), iso_z(now), False


# ---------------------------------------------------------------- images
GENERIC_IMG_RE = re.compile(
    r"logo|favicon|sprite|placeholder|spacer|pixel|blank\.|/static/images/|/static/img/|twitter[-_]?card|"
    r"default[-_/]|avatar|/icons?/|\bicon[-_.]|feedburner|doubleclick|badge|social[-_]share|1x1|loading\.",
    re.I,
)
_ORIGIN_RANK = {"media:content": 0, "enclosure": 1, "summary_img": 2, "content_img": 3, "media:thumbnail": 4}


def _https(url: str | None) -> str | None:
    if not url:
        return None
    u = url.strip()
    if u.startswith("//"):
        u = "https:" + u
    if u.startswith("http://"):
        u = "https://" + u[len("http://"):]
    return u if u.startswith("https://") else None


def is_generic_image(url: str) -> bool:
    return bool(GENERIC_IMG_RE.search(urlparse(url).path)) 


def pick_feed_image(cands: list[ImageCandidate]) -> str | None:
    """Best feed image: TOC-looking <img>/media first (feed order kept inside an origin), https, not generic."""
    best = None
    for i, c in enumerate(cands or []):
        u = _https(c.url)
        if not u or is_generic_image(u):
            continue
        key = (_ORIGIN_RANK.get(c.origin, 9), i)
        if best is None or key < best[0]:
            best = (key, u)
    return best[1] if best else None


def pick_page_image(og_image: str | None, twitter_image: str | None, figure_imgs: list[str]) -> str | None:
    """Page strategy: og:image (non-generic), else first article figure image, else twitter:image."""
    for u in (og_image,):
        u = _https(u)
        if u and not is_generic_image(u):
            return u
    for u in figure_imgs or []:
        u = _https(u)
        if u and not is_generic_image(u):
            return u
    u = _https(twitter_image)
    if u and not is_generic_image(u):
        return u
    return None


# ---------------------------------------------------------------- abstracts
MIN_RSS_ABSTRACT = 200
MIN_ABSTRACT = 40


def _norm(s: str) -> str:
    return re.sub(r"[^a-z]+", " ", s.lower()).strip()


def looks_like_author_list(text: str, authors: list[str]) -> bool:
    if not authors:
        return False
    rest = _norm(text)
    for a in authors:
        rest = rest.replace(_norm(a), " ")
        for part in _norm(a).split():
            if len(part) > 2:
                rest = re.sub(rf"\b{re.escape(part)}\b", " ", rest)
    rest = re.sub(r"\band\b", " ", rest)
    return len(rest.strip()) < 25


_NATURE_PREFIX_RE = re.compile(r"^[^.;]{3,80}, Published online: \d{1,2} \w+ \d{4}; doi:\S+\s*", re.I)


def abstract_candidate(source: str, text: str | None, authors: list[str] | None = None) -> str | None:
    t = " ".join((text or "").split())
    t = _NATURE_PREFIX_RE.sub("", t)  # Springer Nature feeds prefix "Journal, Published online: ...; doi:..."
    if not t:
        return None
    if source == "rss":
        if len(t) < MIN_RSS_ABSTRACT or looks_like_author_list(t, authors or []):
            return None
        return t
    return t if len(t) >= MIN_ABSTRACT else None


def choose_abstract(order: list[str], sources: dict[str, str | None], authors: list[str] | None = None) -> str | None:
    """First valid abstract following the publisher's order (crossref/rss/page/openalex)."""
    for src in order:
        t = abstract_candidate(src, sources.get(src), authors)
        if t:
            return t
    return None


ABSTRACT_MAX = 3000


def cap_abstract(text: str | None, limit: int = ABSTRACT_MAX) -> str | None:
    """Public-JSON size guard: cut very long abstracts at a sentence end (or word end) and add an ellipsis."""
    if not text or len(text) <= limit:
        return text
    cut = text[:limit]
    k = max(cut.rfind(". "), cut.rfind("? "), cut.rfind("! "))
    if k >= limit * 0.6:
        return cut[:k + 1]
    return cut[:cut.rfind(" ")].rstrip(" ,;:") + "…"
