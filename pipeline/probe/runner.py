"""Per-journal probe logic. Every step is guarded: failures are recorded, never raised."""
from __future__ import annotations

import datetime as dt
import threading
import traceback
from collections import Counter
from dataclasses import dataclass

from paperreels_pipeline import chemrxiv, crossref, imagecheck, openalex, pagemeta, rss
from paperreels_pipeline.config import Journal
from paperreels_pipeline.http import HttpClient
from paperreels_pipeline.models import Work

from .recommend import distinct_image_items, recommend

PLAIN_ABSTRACT_MIN = 300
_print_lock = threading.Lock()


@dataclass
class Options:
    n: int = 20
    page_samples: int = 3
    image_samples: int = 3
    days: int = 30


def log(msg: str) -> None:
    with _print_lock:
        print(msg, flush=True)


def pct(count: int, total: int) -> float | None:
    return round(count / total, 3) if total else None


def _err(e: BaseException) -> str:
    return f"{type(e).__name__}: {e}"[:300]


def _item_sample(w: Work) -> dict:
    return {
        "doi": w.doi, "title": (w.title or "")[:160], "date": w.date,
        "abstract_len": len(w.abstract or w.description or ""),
        "images": [{"url": i.url, "origin": i.origin} for i in w.images],
        "primary_field": w.primary_field, "primary_subfield": w.primary_subfield,
    }


# ---- metric builders (pure) -----------------------------------------------------
def summarize_openalex(works: list[Work]) -> dict:
    n = len(works)
    fields = Counter(f"{w.primary_field} / {w.primary_subfield}" for w in works if w.primary_field)
    return {
        "count": n,
        "pct_abstract": pct(sum(1 for w in works if w.abstract), n),
        "pct_topics_keywords": pct(sum(1 for w in works if w.topics or w.keywords), n),
        "pct_doi": pct(sum(1 for w in works if w.doi), n),
        "primary_fields": dict(fields.most_common(8)),
        "samples": [_item_sample(w) for w in works[:10]],
    }


def summarize_crossref(works: list[Work]) -> dict:
    n = len(works)
    return {
        "count": n,
        "pct_abstract": pct(sum(1 for w in works if w.abstract), n),
        "pct_link": pct(sum(1 for w in works if w.has_link), n),
        "samples": [_item_sample(w) for w in works[:10]],
    }


def summarize_feed(works: list[Work]) -> dict:
    n = len(works)
    origins = Counter()
    for w in works:
        for o in {i.origin for i in w.images}:
            origins[o] += 1
    items = [{"doi": w.doi, "images": [{"url": i.url, "origin": i.origin} for i in w.images]} for w in works]
    text_len = lambda w: len(w.abstract or w.description or "")  # noqa: E731
    return {
        "items": n,
        "pct_image": pct(sum(1 for w in works if w.images), n),
        "pct_image_distinct": pct(distinct_image_items(items), n),
        "image_origins": dict(origins),
        "pct_doi": pct(sum(1 for w in works if w.doi), n),
        "pct_abstract": pct(sum(1 for w in works if text_len(w) >= PLAIN_ABSTRACT_MIN), n),
        "samples": [_item_sample(w) for w in works[:10]],
    }


def summarize_pages(pages: list[pagemeta.PageMeta]) -> list[dict]:
    return [p.to_dict() for p in pages]


# ---- steps ------------------------------------------------------------------------
def _step_openalex(j: Journal, client: HttpClient, opts: Options) -> tuple[dict, list[Work]]:
    sid, resolved = j.openalex_source_id, False
    if not sid:
        sid, err = openalex.resolve_source_id(client, j.issns)
        resolved = True
        if not sid:
            return {"error": f"could not resolve source id: {err}"}, []
    since = (dt.date.today() - dt.timedelta(days=opts.days)).isoformat()
    works, r = openalex.fetch_recent_works(client, sid, since, opts.n)
    out = {"source_id": sid, "source_id_resolved_at_runtime": resolved, "http_status": r.status, "since": since}
    if r.error or not r.ok:
        out["error"] = r.error or f"HTTP {r.status}"
    out.update(summarize_openalex(works))
    return out, works


def _step_crossref(j: Journal, client: HttpClient, opts: Options) -> dict:
    if j.crossref_prefix:
        works, r = crossref.fetch_recent_by_prefix(client, j.crossref_prefix, opts.n)
        used = f"prefix:{j.crossref_prefix}"
    else:
        works, r, used = [], None, None
        for issn in j.issns:
            works, r = crossref.fetch_recent_by_issn(client, issn, opts.n)
            used = f"issn:{issn}"
            if works:
                break
    if r is None:
        return {"error": "no ISSN or prefix"}
    out = {"query": used, "http_status": r.status}
    if r.error or not r.ok:
        out["error"] = r.error or f"HTTP {r.status}"
    out.update(summarize_crossref(works))
    return out


def _step_feed(j: Journal, client: HttpClient, opts: Options) -> tuple[dict, list[Work]]:
    tried, chosen, works, kind = [], None, [], "none"
    if j.rss:
        kind = "rss"
        for url in j.rss:
            try:
                r, fp = rss.fetch_feed(client, url)
                tried.append({"url": r.requested_url or url, "http_status": r.status, "items": len(fp.items),
                              "bot_wall": fp.bot_wall, "block_reason": fp.block_reason,
                              "error": r.error or fp.parse_error})
                if fp.items:
                    chosen, works = tried[-1], fp.items
                    break
            except Exception as e:  # noqa: BLE001
                tried.append({"url": url, "error": _err(e)})
    elif j.api:
        kind = "chemrxiv-api"
        try:
            works, r, wall = chemrxiv.fetch_items(client, j.api, opts.n)
            tried.append({"url": r.requested_url, "http_status": r.status, "items": len(works),
                          "bot_wall": wall is not None, "block_reason": wall, "error": r.error})
            if works:
                chosen = tried[-1]
        except Exception as e:  # noqa: BLE001
            tried.append({"url": j.api, "error": _err(e)})
    out = {"kind": kind, "tried": tried, "url": chosen["url"] if chosen else None}
    last = chosen or (tried[-1] if tried else {})
    out["http_status"] = last.get("http_status")
    out["bot_wall"] = any(t.get("bot_wall") for t in tried) if not chosen else False
    out.update(summarize_feed(works))
    return out, works


def _step_pages(dois: list[str], client: HttpClient) -> list[pagemeta.PageMeta]:
    pages = []
    for d in dois:
        try:
            pages.append(pagemeta.fetch_page_meta(client, d))
        except Exception as e:  # noqa: BLE001
            pages.append(pagemeta.PageMeta(doi=d, error=_err(e)))
    return pages


def _spread(seq: list, k: int) -> list:
    """k items spread over seq (not just the first k)."""
    if k <= 0 or not seq:
        return []
    if len(seq) <= k:
        return list(seq)
    return [seq[int(i * len(seq) / k)] for i in range(k)]


def probe_journal(j: Journal, client: HttpClient, opts: Options) -> dict:
    res: dict = {"id": j.id, "name": j.name, "publisher": j.publisher, "scope": j.scope, "errors": []}

    def guard(key, fn, default):
        try:
            return fn()
        except Exception as e:  # noqa: BLE001
            res["errors"].append(f"{key}: {_err(e)}")
            log(f"[{j.id}] {key} FAILED: {_err(e)}")
            res[key] = {"error": _err(e), "trace": traceback.format_exc(limit=3)}
            return default

    oa_works: list[Work] = []
    feed_works: list[Work] = []
    res.update(openalex={}, crossref={}, feed={})

    r = guard("openalex", lambda: _step_openalex(j, client, opts), None)
    if r is not None:
        res["openalex"], oa_works = r
    log(f"[{j.id}] openalex: {res['openalex'].get('count', 0)} works, abstract={res['openalex'].get('pct_abstract')}"
        + (f" ERR {res['openalex']['error']}" if res["openalex"].get("error") else ""))

    r = guard("crossref", lambda: _step_crossref(j, client, opts), None)
    if r is not None:
        res["crossref"] = r
    cr = res["crossref"]
    log(f"[{j.id}] crossref: {cr.get('count', 0)} works, abstract={cr.get('pct_abstract')}"
        + (f" ERR {cr['error']}" if cr.get("error") else ""))

    r = guard("feed", lambda: _step_feed(j, client, opts), None)
    if r is not None:
        res["feed"], feed_works = r
    res["feed"].setdefault("kind", "none")
    fd = res["feed"]
    log(f"[{j.id}] feed({fd.get('kind')}): {fd.get('items', 0)} items, images={fd.get('pct_image')}, "
        f"doi={fd.get('pct_doi')}, status={fd.get('http_status')}, bot_wall={fd.get('bot_wall')}")

    # join: do the newest OpenAlex DOIs appear in the feed?
    oa_dois = {w.doi for w in oa_works if w.doi}
    feed_dois = {w.doi for w in feed_works if w.doi}
    res["join"] = {
        "openalex_dois": len(oa_dois), "feed_dois": len(feed_dois),
        "pct_openalex_in_feed": pct(len(oa_dois & feed_dois), len(oa_dois)) if feed_dois else None,
    }

    # page meta on a few DOIs (feed DOIs first, then OpenAlex, then Crossref-free)
    pool = [w.doi for w in feed_works if w.doi] or [w.doi for w in oa_works if w.doi]
    pool = list(dict.fromkeys(pool))
    sample_dois = _spread(pool, opts.page_samples)
    pages = guard("pages_step", lambda: _step_pages(sample_dois, client), None) or []
    res["pages"] = summarize_pages(pages)
    res.pop("pages_step", None)
    log(f"[{j.id}] pages: {len(pages)} sampled, blocked={sum(p.blocked for p in pages)}, "
        f"og:image={sum(bool(p.og_image) for p in pages)}, citation_abstract={sum(bool(p.citation_abstract) for p in pages)}")

    # image hotlink test: RSS/API images first, else og:image
    cands = [(w.images[0].url, "rss" if fd.get("kind") == "rss" else "api", w.doi) for w in feed_works if w.images]
    cands = _spread(cands, opts.image_samples)
    if not cands:
        cands = _spread([(p.og_image, "og", p.doi) for p in pages if p.og_image and not p.blocked], opts.image_samples)
    checks = []
    for url, src, doi in cands:
        try:
            d = imagecheck.check_image(client, url).to_dict()
        except Exception as e:  # noqa: BLE001
            res["errors"].append(f"image: {_err(e)}")
            continue
        d.update(source=src, doi=doi)
        checks.append(d)
    res["images"] = checks
    log(f"[{j.id}] images: tested {len(checks)}: {[c['verdict'] for c in checks]}")

    # gallery material
    res["gallery"] = {
        "rss": [{"url": w.images[0].url, "doi": w.doi, "origin": w.images[0].origin} for w in feed_works if w.images][:6],
        "og": [{"url": p.og_image, "doi": p.doi, "origin": "og:image"} for p in pages if p.og_image][:6],
        "feed_kind": fd.get("kind"),
    }

    for key in ("openalex", "crossref", "feed"):
        if res[key].get("error"):
            res["errors"].append(f"{key}: {res[key]['error']}")
    res["errors"] = list(dict.fromkeys(res["errors"]))
    res["recommendation"] = recommend(res)
    rec = res["recommendation"]
    log(f"[{j.id}] => image={rec['image_source']}, abstract={rec['abstract_source']}, hotlink={rec['hotlink']}")
    return res
