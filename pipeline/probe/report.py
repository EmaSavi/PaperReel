"""Write results.json, results.csv, report.md and gallery.html (no secrets in any of them)."""
from __future__ import annotations

import csv
import datetime as dt
import html
import json
from collections import Counter, defaultdict
from pathlib import Path

from .recommend import RULES_TEXT

PUBLISHERS = ["acs", "wiley", "rsc", "nature", "aaas", "cell", "chemrxiv"]


def fmt(v) -> str:
    if v is None:
        return "-"
    if isinstance(v, float):
        return f"{v:.0%}"
    return str(v)


def csv_row(r: dict) -> dict:
    oa, cr, fd, jn, rec = (r.get(k) or {} for k in ("openalex", "crossref", "feed", "join", "recommendation"))
    pages = r.get("pages") or []
    return {
        "id": r["id"], "publisher": r.get("publisher"), "scope": r.get("scope"),
        "oa_count": oa.get("count"), "oa_pct_abstract": oa.get("pct_abstract"),
        "oa_pct_topics_keywords": oa.get("pct_topics_keywords"), "oa_pct_doi": oa.get("pct_doi"),
        "cr_count": cr.get("count"), "cr_pct_abstract": cr.get("pct_abstract"), "cr_pct_link": cr.get("pct_link"),
        "feed_kind": fd.get("kind"), "feed_url": fd.get("url"), "feed_http_status": fd.get("http_status"),
        "feed_items": fd.get("items"), "feed_pct_image": fd.get("pct_image"),
        "feed_pct_image_distinct": fd.get("pct_image_distinct"),
        "feed_image_origins": ";".join(f"{k}={v}" for k, v in (fd.get("image_origins") or {}).items()),
        "feed_pct_doi": fd.get("pct_doi"), "feed_pct_abstract300": fd.get("pct_abstract"),
        "feed_bot_wall": fd.get("bot_wall"), "join_pct_openalex_in_feed": jn.get("pct_openalex_in_feed"),
        "pages_sampled": len(pages), "pages_blocked": sum(1 for p in pages if p.get("blocked")),
        "pages_og_image": sum(1 for p in pages if p.get("og_image")),
        "pages_citation_abstract": sum(1 for p in pages if p.get("citation_abstract")),
        "rec_image": rec.get("image_source"), "rec_abstract": rec.get("abstract_source"),
        "rec_hotlink": rec.get("hotlink"), "errors": " | ".join(r.get("errors") or []),
    }


def write_csv(results: list[dict], path: Path) -> None:
    rows = [csv_row(r) for r in results]
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()) if rows else ["id"])
        w.writeheader()
        w.writerows(rows)


def write_json(results: list[dict], meta: dict, path: Path) -> None:
    path.write_text(json.dumps({"meta": meta, "journals": results}, indent=2, ensure_ascii=False), encoding="utf-8")


def publisher_summary(results: list[dict]) -> list[dict]:
    groups = defaultdict(list)
    for r in results:
        groups[r.get("publisher")].append(r)
    out = []
    for pub in sorted(groups, key=lambda p: (PUBLISHERS.index(p) if p in PUBLISHERS else 99, str(p))):
        rs = groups[pub]
        recs = [r.get("recommendation") or {} for r in rs]
        blocked_feed = sum(1 for r in rs if (r.get("feed") or {}).get("bot_wall"))
        pages = [p for r in rs for p in r.get("pages") or []]
        out.append({
            "publisher": pub, "journals": len(rs),
            "image": dict(Counter(x.get("image_source") for x in recs)),
            "abstract": dict(Counter(x.get("abstract_source") for x in recs)),
            "hotlink": dict(Counter(x.get("hotlink") for x in recs)),
            "feed_bot_wall": blocked_feed,
            "pages_blocked": f"{sum(1 for p in pages if p.get('blocked'))}/{len(pages)}",
        })
    return out


def _counter(d: dict) -> str:
    return ", ".join(f"{k} x{v}" for k, v in d.items())


def write_markdown(results: list[dict], meta: dict, path: Path) -> None:
    L = ["# PaperReels Phase 0 source probe", "",
         f"- Date: {meta['date']}", f"- CLI arguments: `{meta['argv']}`",
         f"- Journals probed: {len(results)}", "", "## Summary", "",
         "| journal | publisher | OA abs | CR abs | feed items | feed img | feed DOI | feed abs | OA in feed | pages blocked | image source | abstract source | hotlink |",
         "|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in results:
        oa, cr, fd, jn, rec = (r.get(k) or {} for k in ("openalex", "crossref", "feed", "join", "recommendation"))
        pages = r.get("pages") or []
        L.append("| " + " | ".join([
            r["id"], str(r.get("publisher")), fmt(oa.get("pct_abstract")), fmt(cr.get("pct_abstract")),
            str(fd.get("items", 0)) + (" (BOT WALL)" if fd.get("bot_wall") else ""), fmt(fd.get("pct_image")),
            fmt(fd.get("pct_doi")), fmt(fd.get("pct_abstract")), fmt(jn.get("pct_openalex_in_feed")),
            f"{sum(1 for p in pages if p.get('blocked'))}/{len(pages)}",
            rec.get("image_source", "-"), rec.get("abstract_source", "-"), rec.get("hotlink", "-")]) + " |")
    L += ["", "## Per-publisher summary", "",
          "| publisher | journals | image source | abstract source | hotlink | feed bot walls | pages blocked |",
          "|---|---|---|---|---|---|---|"]
    for s in publisher_summary(results):
        L.append(f"| {s['publisher']} | {s['journals']} | {_counter(s['image'])} | {_counter(s['abstract'])} | "
                 f"{_counter(s['hotlink'])} | {s['feed_bot_wall']} | {s['pages_blocked']} |")
    L += ["", "## Recommendation rules", "", "```", RULES_TEXT.rstrip(), "```", "", "## Per-journal details", ""]
    for r in results:
        oa, cr, fd, jn, rec = (r.get(k) or {} for k in ("openalex", "crossref", "feed", "join", "recommendation"))
        L += [f"### {r['id']} - {r.get('name')} ({r.get('publisher')}, scope={r.get('scope')})", "",
              f"- **Recommendation**: image = `{rec.get('image_source')}` ({rec.get('image_note')}); "
              f"abstract = `{rec.get('abstract_source')}` ({rec.get('abstract_note')}); hotlink = `{rec.get('hotlink')}`",
              f"- OpenAlex: source `{oa.get('source_id')}`"
              + (" (resolved at runtime)" if oa.get("source_id_resolved_at_runtime") else "")
              + f", {oa.get('count', 0)} works, abstract {fmt(oa.get('pct_abstract'))}, topics/keywords "
              f"{fmt(oa.get('pct_topics_keywords'))}, DOI {fmt(oa.get('pct_doi'))}; fields: {_counter(oa.get('primary_fields') or {}) or '-'}",
              f"- Crossref ({cr.get('query')}): {cr.get('count', 0)} works, abstract {fmt(cr.get('pct_abstract'))}, links {fmt(cr.get('pct_link'))}",
              f"- Feed ({fd.get('kind')}): {fd.get('url') or 'none usable'}; HTTP {fd.get('http_status')}; {fd.get('items', 0)} items; "
              f"images {fmt(fd.get('pct_image'))} (distinct {fmt(fd.get('pct_image_distinct'))}) from "
              f"{_counter(fd.get('image_origins') or {}) or '-'}; DOI {fmt(fd.get('pct_doi'))}; "
              f"abstract>=300 chars {fmt(fd.get('pct_abstract'))}; bot wall: {fd.get('bot_wall')}",
              f"- Join: {fmt(jn.get('pct_openalex_in_feed'))} of {jn.get('openalex_dois')} OpenAlex DOIs found in feed ({jn.get('feed_dois')} feed DOIs)"]
        for t in fd.get("tried") or []:
            L.append(f"  - tried {t.get('url')}: HTTP {t.get('http_status')}, {t.get('items')} items, "
                     f"bot_wall={t.get('bot_wall')} {t.get('block_reason') or ''} {t.get('error') or ''}".rstrip())
        for p in r.get("pages") or []:
            L.append(f"- Page {p['doi']}: HTTP {p.get('status')}, blocked={p.get('blocked')} {p.get('block_reason') or ''}, "
                     f"og:image={'yes' if p.get('og_image') else 'no'}, citation_abstract={'yes' if p.get('citation_abstract') else 'no'}"
                     + (f", error={p['error']}" if p.get("error") else ""))
        for i in r.get("images") or []:
            L.append(f"- Hotlink [{i['source']}] {i['url']}: no-referer {i['no_referer'].get('status')}/{i['no_referer'].get('is_image')}, "
                     f"referer {i['with_referer'].get('status')}/{i['with_referer'].get('is_image')} => {i['verdict']}")
        if r.get("errors"):
            L.append(f"- Errors: {'; '.join(r['errors'])}")
        L.append("")
    path.write_text("\n".join(L), encoding="utf-8")


def write_gallery(results: list[dict], meta: dict, path: Path) -> None:
    def esc(x):
        return html.escape(str(x or ""), quote=True)

    def cell(it, label):
        doi = it.get("doi")
        link = f'<a href="https://doi.org/{esc(doi)}" target="_blank" rel="noreferrer">{esc(doi)}</a>' if doi else "no DOI"
        return (f'<figure><img src="{esc(it["url"])}" referrerpolicy="no-referrer" loading="lazy" alt="">'
                f'<figcaption>{esc(label)}<br>{link}</figcaption></figure>')

    parts = ["<!doctype html><html><head><meta charset='utf-8'><title>PaperReels gallery</title><style>",
             "body{background:#111;color:#ddd;font:14px system-ui,sans-serif;margin:16px}a{color:#8ab4ff}",
             "h2{margin:28px 0 4px}h3{margin:10px 0 4px;font-size:13px;color:#aaa;font-weight:normal}",
             ".row{display:flex;gap:10px;flex-wrap:wrap}figure{margin:0;width:200px}",
             "img{width:200px;height:150px;object-fit:contain;background:#222;display:block;border-radius:4px}",
             "figcaption{font-size:11px;color:#999;word-break:break-all;margin-top:3px}</style></head><body>",
             f"<h1>PaperReels image gallery</h1><p>{esc(meta['date'])} - {esc(meta['argv'])}</p>"]
    for r in results:
        g = r.get("gallery") or {}
        rec = r.get("recommendation") or {}
        parts.append(f"<h2>{esc(r['id'])} <small style='color:#888'>{esc(r.get('publisher'))} - image: {esc(rec.get('image_source'))}</small></h2>")
        any_ = False
        for key, label in (("rss", "feed/api images"), ("og", "page og:image")):
            items = g.get(key) or []
            if not items:
                continue
            any_ = True
            parts.append(f"<h3>{label}</h3><div class='row'>" + "".join(cell(i, f"{label} ({i.get('origin')})") for i in items[:6]) + "</div>")
        if not any_:
            parts.append("<h3>no images found</h3>")
    parts.append("</body></html>")
    path.write_text("\n".join(parts), encoding="utf-8")


def write_all(results: list[dict], argv: str, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    meta = {"date": dt.datetime.now().astimezone().strftime("%Y-%m-%d %H:%M %Z"), "argv": argv}
    write_json(results, meta, out_dir / "results.json")
    write_csv(results, out_dir / "results.csv")
    write_markdown(results, meta, out_dir / "report.md")
    write_gallery(results, meta, out_dir / "gallery.html")
