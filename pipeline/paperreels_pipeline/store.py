"""Output store: day files are the pipeline state (see docs/data-format.md)."""
from __future__ import annotations

import datetime as dt
import json
import os
from pathlib import Path

from .select import iso_z

PAPER_KEYS = [
    "doi", "title", "journal", "date", "online_at", "authors", "abstract", "keywords", "topics",
    "toc_image_url", "image_source", "url", "type", "sources", "first_seen_at",
]
SOURCE_ORDER = ["rss", "crossref", "page", "openalex"]
FILL_SCALARS = ("title", "abstract", "toc_image_url", "image_source")
FILL_LISTS = ("authors", "keywords", "topics")


def long_path(p) -> str:
    """Absolute path; on Windows with the long-path prefix so very deep project paths work."""
    s = os.path.abspath(str(p))
    if os.name == "nt" and not s.startswith("\\\\?\\"):
        s = "\\\\?\\" + s
    return s


def atomic_write_text(path, text: str) -> None:
    lp = long_path(path)
    Path(lp).parent.mkdir(parents=True, exist_ok=True)
    tmp = lp + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, lp)


def read_text(path) -> str | None:
    try:
        with open(long_path(path), "r", encoding="utf-8") as f:
            return f.read()
    except OSError:
        return None


def normalize_paper(p: dict) -> dict:
    out = {k: p.get(k) for k in PAPER_KEYS}
    for k in ("authors", "keywords", "topics", "sources"):
        out[k] = list(p.get(k) or [])
    out["sources"] = sorted(set(out["sources"]), key=lambda s: (SOURCE_ORDER.index(s) if s in SOURCE_ORDER else 99, s))
    return out


def merge_paper(existing: dict | None, new: dict) -> dict:
    """Fill-only merge: empty fields of `existing` are filled from `new`; nothing is ever blanked.
    date/online_at/first_seen_at/journal/doi of an existing paper are kept (a paper stays in its day file)."""
    if existing is None:
        return normalize_paper(new)
    m = normalize_paper(existing)
    for k in FILL_SCALARS:
        if not m.get(k) and new.get(k):
            m[k] = new[k]
    if m.get("toc_image_url") and not m.get("image_source"):
        m["image_source"] = new.get("image_source")
    for k in FILL_LISTS:
        if not m[k] and new.get(k):
            m[k] = list(new[k])
    m["sources"] = normalize_paper({"sources": m["sources"] + list(new.get("sources") or [])})["sources"]
    return m


def _dump(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, indent=1) + "\n"


def _dump_day(arr: list[dict]) -> str:
    """One compact JSON object per line (valid JSON array; ~7 % smaller than indent=1, still diff-friendly)."""
    body = ",\n".join(json.dumps(p, ensure_ascii=False, separators=(",", ":")) for p in arr)
    return "[\n" + body + "\n]\n"


def sort_papers(papers: list[dict]) -> list[dict]:
    """online_at descending, DOI ascending as tiebreak (deterministic)."""
    by_doi = sorted(papers, key=lambda p: p["doi"])
    return sorted(by_doi, key=lambda p: p["online_at"], reverse=True)


def load_existing(out_dir) -> dict[str, dict]:
    papers: dict[str, dict] = {}
    pdir = Path(out_dir) / "papers"
    try:
        names = sorted(os.listdir(long_path(pdir)))
    except OSError:
        return papers
    for n in names:
        if not n.endswith(".json"):
            continue
        txt = read_text(pdir / n)
        try:
            arr = json.loads(txt or "[]")
        except ValueError:
            continue
        for p in arr:
            if isinstance(p, dict) and p.get("doi"):
                papers[p["doi"]] = normalize_paper(p)
    return papers


def journal_entry(j, retention_days: int | None = None) -> dict:
    e = {"id": j.id, "name": j.name, "abbrev": j.abbrev, "publisher": j.publisher,
         "accent": j.accent, "default": bool(j.default)}
    if getattr(j, "archive_days", None) and (retention_days is None or j.archive_days > retention_days):
        e["archive_days"] = j.archive_days
    return e


def write_output(out_dir, papers: dict[str, dict], journals, retention_days: int, now: dt.datetime) -> dict:
    """Drop papers older than their journal's retention, write changed day files + index.json. Returns stats."""
    out = Path(out_dir)
    keep_days = {j.id: max(retention_days, getattr(j, "archive_days", None) or 0) for j in journals}
    cutoffs = {d: (now.date() - dt.timedelta(days=d)).isoformat() for d in set(keep_days.values()) | {retention_days}}
    cutoff_of = lambda jid: cutoffs[keep_days.get(jid, retention_days)]  # noqa: E731
    kept = {d: p for d, p in papers.items() if p["date"] >= cutoff_of(p.get("journal"))}
    dropped = len(papers) - len(kept)
    by_day: dict[str, list[dict]] = {}
    for p in kept.values():
        by_day.setdefault(p["date"], []).append(p)

    old_index = None
    txt = read_text(out / "index.json")
    if txt:
        try:
            old_index = json.loads(txt)
        except ValueError:
            old_index = None
    old_days = {d["date"]: d for d in (old_index or {}).get("days", [])}

    days_meta, written = [], 0
    for day in sorted(by_day, reverse=True):
        arr = sort_papers(by_day[day])
        rel = f"papers/{day}.json"
        text = _dump_day(arr)
        if read_text(out / rel) != text:
            atomic_write_text(out / rel, text)
            written += 1
            updated = iso_z(now)
        else:
            updated = (old_days.get(day) or {}).get("updated_at") or iso_z(now)
        days_meta.append({"date": day, "file": rel, "count": len(arr), "updated_at": updated,
                          "journals": sorted({p["journal"] for p in arr})})

    # remove day files that are expired or empty
    try:
        for n in os.listdir(long_path(out / "papers")):
            if n.endswith(".json") and n[:-5] not in by_day:
                os.remove(long_path(out / "papers" / n))
    except OSError:
        pass

    index = {
        "version": 1,
        "generated_at": iso_z(now),
        "retention_days": retention_days,
        "journals": [journal_entry(j, retention_days) for j in journals],
        "days": days_meta,
    }
    if old_index is not None:
        a = {k: v for k, v in old_index.items() if k != "generated_at"}
        b = {k: v for k, v in index.items() if k != "generated_at"}
        if a == b:
            index["generated_at"] = old_index.get("generated_at", index["generated_at"])
    itext = _dump(index)
    if read_text(out / "index.json") != itext:
        atomic_write_text(out / "index.json", itext)
    return {"days": len(days_meta), "files_written": written, "dropped": dropped, "papers": len(kept), "index": index}
