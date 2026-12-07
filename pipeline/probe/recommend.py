"""Per-journal strategy recommendation, computed by explicit rules (see RULES_TEXT)."""
from __future__ import annotations

import math

THRESHOLD = 0.7

RULES_TEXT = """\
Image source:
  1. `rss` if the feed was fetched (not a bot wall) and >= 70% of its items have at least one
     distinct image candidate (generic images are ignored: URL contains "logo", "default" or
     "placeholder", or the same URL is shared by several different DOIs). For ChemRxiv the
     "feed" is the public API.
  2. else `page og:image` if the sampled landing pages were not blocked (no sample blocked),
     every sample has og:image, and none looks generic (same og:image on different DOIs, or URL
     containing "logo"/"default"/"placeholder"). With a single page sample the cross-DOI check is
     impossible, so the evidence is weaker (noted in the output).
  3. else `generated` fallback (render a typographic card).
Abstract source: first of `openalex`, `crossref`, `rss description` (plain text >= 300 chars),
  `page citation_abstract` whose coverage is >= 70%; otherwise `none`.
Hotlink (for the tested image URLs): `ok` if >= 50% of tested URLs work without a Referer;
  `ok-any` if not, but >= 50% work with Referer https://paperreels.github.io/; `needs proxy`
  otherwise; `untested` if no image URL was tested. "Works" = HTTP 200 and the bytes really are an image.
"""

GENERIC_HINTS = ("logo", "default", "placeholder")


def is_generic_url(url: str | None) -> bool:
    low = (url or "").lower()
    return any(h in low for h in GENERIC_HINTS)


def distinct_image_items(items: list[dict]) -> int:
    """Count items (dicts with 'doi' and 'images' [{url,origin}]) having a non-generic, non-shared image."""
    owners: dict[str, set] = {}
    for i, it in enumerate(items):
        for img in it.get("images") or []:
            owners.setdefault(img["url"], set()).add(it.get("doi") or f"#{i}")
    n = 0
    for it in items:
        if any(not is_generic_url(img["url"]) and len(owners[img["url"]]) == 1 for img in it.get("images") or []):
            n += 1
    return n


def _pct(x: float | None) -> float:
    return x if isinstance(x, (int, float)) else 0.0


def recommend_image(feed: dict, pages: list[dict]) -> tuple[str, str]:
    items = feed.get("items") or 0
    if items and not feed.get("bot_wall") and _pct(feed.get("pct_image_distinct")) >= THRESHOLD:
        return "rss", f"{_pct(feed['pct_image_distinct']):.0%} of feed items have a distinct image"
    n = len(pages)
    blocked = sum(1 for p in pages if p.get("blocked"))
    if n and blocked == 0:
        ogs = [p.get("og_image") for p in pages]
        if all(ogs):
            generic = any(is_generic_url(o) for o in ogs)
            dup = len(ogs) > 1 and len(set(ogs)) < len(ogs)
            if not generic and not dup:
                note = "og:image differs per DOI" if n > 1 else "only 1 page sampled (weak evidence)"
                return "page og:image", note
            return "generated", "og:image looks generic (logo/default or shared across DOIs)"
        return "generated", "og:image missing on some sampled pages"
    if n and blocked:
        return "generated", f"landing pages blocked ({blocked}/{n})"
    return "generated", "no usable feed images and no page samples"


def recommend_abstract(openalex: dict, crossref: dict, feed: dict, pages: list[dict]) -> tuple[str, str]:
    if _pct(openalex.get("pct_abstract")) >= THRESHOLD:
        return "openalex", f"{openalex['pct_abstract']:.0%} coverage"
    if _pct(crossref.get("pct_abstract")) >= THRESHOLD:
        return "crossref", f"{crossref['pct_abstract']:.0%} coverage"
    if _pct(feed.get("pct_abstract")) >= THRESHOLD:
        return "rss description", f"{feed['pct_abstract']:.0%} coverage"
    ok = [p for p in pages if p.get("citation_abstract")]
    if pages and len(ok) / len(pages) >= THRESHOLD:
        return "page citation_abstract", f"{len(ok)}/{len(pages)} sampled pages"
    return "none", "no source reaches 70% coverage"


def recommend_hotlink(images: list[dict]) -> str:
    if not images:
        return "untested"
    half = math.ceil(len(images) / 2)
    if sum(1 for i in images if i["no_referer"].get("status") == 200 and i["no_referer"].get("is_image")) >= half:
        return "ok"
    if sum(1 for i in images if i["with_referer"].get("status") == 200 and i["with_referer"].get("is_image")) >= half:
        return "ok-any"
    return "needs proxy"


def recommend(res: dict) -> dict:
    feed = res.get("feed") or {}
    pages = res.get("pages") or []
    img, img_note = recommend_image(feed, pages)
    ab, ab_note = recommend_abstract(res.get("openalex") or {}, res.get("crossref") or {}, feed, pages)
    return {
        "image_source": img, "image_note": img_note,
        "abstract_source": ab, "abstract_note": ab_note,
        "hotlink": recommend_hotlink(res.get("images") or []),
    }
