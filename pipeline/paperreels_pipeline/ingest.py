"""Phase 1 ingest: feeds + Crossref discovery, OpenAlex enrichment, optional page fetch, merge into day files.

    uv run python -m paperreels_pipeline.ingest --out <dir> [--journals jacs,angew,chemsci] [--days 7]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import time
import traceback
from dataclasses import dataclass, field
from pathlib import Path

from . import acscdn, chemfilter, crossref, openalex, pmc, rss
from .config import PIPELINE_ROOT, Journal, Publisher, load_journals, load_publishers
from .http import HttpClient
from .models import Work
from .pagefetch import PageInfo, fetch_page, foreign_figure, load_attempts, save_attempts
from .select import cap_abstract, choose_abstract, choose_date, iso_z, pick_feed_image, pick_page_image
from .store import atomic_write_text, load_existing, merge_paper, normalize_paper, read_text, write_output
from .textclean import clean_title, exclusion_reason, journal_rule_reason

DEFAULT_JOURNALS = ["jacs", "angew", "chemsci"]
ENRICH_LOOKBACK_DAYS = 30
CHEM_RECHECK_DAYS = 14        # keyword-excluded papers are re-evaluated for this long (OpenAlex topics lag)
BACKFILL_PER_RUN = 4          # journals whose archive is filled per run (spreads Crossref/OpenAlex/page load)
CROSSREF_BUDGET_S = 300       # per-journal time budget for Crossref paging (partial result + note when exceeded)
MULTI_FEED_PUBLISHERS = {"acs", "cell"}   # use every listed feed (asap + currentIssue / inpress + current)
PAGE_RETRY_DAYS = 10         # a page without an image is fetched again while the paper is this young
PAGE_RETRY_HOURS = 12        # ... at most this often (new Nature articles get their figures hours later)
PMC_LOOKUPS_PER_RUN = 400    # DOIs sent to the PMC ID converter per journal and run
PMC_PAGES_PER_RUN = 60       # PMC article pages per journal and run (1 s apart)
PMC_RETRY_HOURS = 24         # a paper not (yet) in PMC is looked up again after this long
ACS_CDN_PER_RUN = 50         # papers per journal and run whose TOC graphic is looked up on ACS's image CDN


@dataclass
class Cand:
    doi: str
    feed: Work | None = None
    cr: Work | None = None
    oa: Work | None = None
    page: PageInfo | None = None
    existing: dict | None = None
    pmc_image: str | None = None
    cdn_image: str | None = None


@dataclass
class JournalStats:
    id: str
    candidates: int = 0
    new: int = 0
    updated: int = 0
    with_image: int = 0
    with_abstract: int = 0
    excluded: int = 0          # title/type/journal-rule exclusions (non-research content)
    chem_excluded: int = 0     # dropped by the chemistry filter (generalists)
    pages_fetched: int = 0
    seconds: float = 0.0
    notes: list[str] = field(default_factory=list)

    def line(self) -> str:
        s = (f"{self.id:<12} seen {self.candidates:>4}  new {self.new:>4}  updated {self.updated:>4}  "
             f"image {self.with_image:>4}  abstract {self.with_abstract:>4}  excluded {self.excluded:>3}"
             f"  chem-excl {self.chem_excluded:>4}")
        if self.pages_fetched:
            s += f"  pages {self.pages_fetched}"
        if self.notes:
            s += "  [" + "; ".join(self.notes) + "]"
        return s


# ------------------------------------------------------------------ discovery
def discover_feed(client: HttpClient, j: Journal, pub: Publisher, notes: list[str]) -> list[Work]:
    """First working feed URL; for ACS also `currentIssue.xml` (70+ items with images), for Cell Press all feeds."""
    items: list[Work] = []
    primary_done = False
    for url in j.rss:
        is_current = pub.id in MULTI_FEED_PUBLISHERS and (pub.id == "cell" or url.endswith("currentIssue.xml"))
        if primary_done and not is_current:
            continue
        _, fp = rss.fetch_feed(client, url)
        if fp.items:
            items += fp.items
            if not is_current:
                primary_done = True
        elif fp.bot_wall:
            notes.append(f"feed blocked: {url.rsplit('/', 1)[-1]}")
    if j.rss and not items:
        notes.append("no feed items")
    return items


def discover_crossref(client: HttpClient, j: Journal, since: str, notes: list[str],
                      budget_s: float = CROSSREF_BUDGET_S) -> list[Work]:
    if j.crossref_prefix:  # ChemRxiv: no ISSN query; posted-content under the DOI prefix
        works, err = crossref.fetch_indexed_since(client, since, prefix=j.crossref_prefix, work_type="posted-content",
                                                  deadline_s=budget_s)
        if err:
            notes.append(f"crossref: {err}")
        return works
    works: list[Work] = []
    err = None
    for issn in j.issns:
        works, err = crossref.fetch_indexed_since(client, since, issn=issn, work_type="journal-article",
                                                  deadline_s=budget_s)
        if works:
            break
    if err:
        notes.append(f"crossref: {err}")
    return works


def date_candidates(c: Cand) -> list[str | None]:
    """Ordered candidates for the online date. Crossref published-online / posted beats the feed pubDate, which for
    some publishers (Wiley issue articles, ACS currentIssue) is the ISSUE date; the feed timestamp is still used for
    its time-of-day when it falls on the same day (better "newest" sorting)."""
    feed_ts = (c.feed.ts or c.feed.date) if c.feed else None
    on = c.cr.online_date if c.cr else None
    created = c.cr.created if c.cr else None
    if on and feed_ts and feed_ts[:10] == on:
        return [feed_ts, on, created]
    if on:
        return [on, created] if not feed_ts else [on, feed_ts, created]
    return [feed_ts, created]


# ------------------------------------------------------------------ record building
def best_title(c: Cand) -> str:
    for raw in ((c.cr.title if c.cr else None), (c.feed.title if c.feed else None)):
        t = clean_title(raw)
        if t:
            return t
    return (c.existing or {}).get("title") or ""


def build_record(c: Cand, j: Journal, pub: Publisher, now: dt.datetime) -> dict:
    ex = c.existing
    authors = (c.cr.authors if c.cr and c.cr.authors else None) or (c.feed.authors if c.feed and c.feed.authors else None) \
        or (c.oa.authors if c.oa else None) or []
    if ex:
        date, online_at, first_seen = ex["date"], ex["online_at"], ex["first_seen_at"]
    else:
        date, online_at, _ = choose_date(date_candidates(c), now)
        first_seen = iso_z(now)

    image, image_source = None, None
    if pub.image == "rss" and c.feed:
        image = pick_feed_image(c.feed.images)
        image_source = "rss" if image else None
    elif pub.image == "page" and c.page and c.page.ok:
        image = pick_page_image(c.page.og_image, c.page.twitter_image, c.page.figure_imgs)
        image_source = "page" if image else None
    if not image and c.cdn_image:
        image, image_source = c.cdn_image, "cdn"
    if not image and c.pmc_image:
        image, image_source = c.pmc_image, "pmc"

    abstract = choose_abstract(pub.abstract, {
        "crossref": c.cr.abstract if c.cr else None,
        "rss": c.feed.description if c.feed else None,
        "page": c.page.abstract if c.page and c.page.ok else None,
        "openalex": c.oa.abstract if c.oa else None,
    }, authors)
    abstract = cap_abstract(abstract)

    seen_kw: dict[str, None] = {}
    for k in (c.oa.keywords if c.oa else []):
        seen_kw.setdefault(k.strip().lower(), None)
    sources = []
    if c.feed:
        sources.append("rss")
    if c.cr:
        sources.append("crossref")
    if c.page and c.page.ok:
        sources.append("page")
    if c.oa:
        sources.append("openalex")
    is_preprint = pub.id == "chemrxiv" or (c.cr is not None and c.cr.type == "posted-content")
    return {
        "doi": c.doi, "title": best_title(c), "journal": j.id, "date": date, "online_at": online_at,
        "authors": authors, "abstract": abstract, "keywords": [k for k in seen_kw if k],
        "topics": list(dict.fromkeys(c.oa.topics)) if c.oa else [],
        "toc_image_url": image, "image_source": image_source,
        "url": f"https://doi.org/{c.doi}", "type": "preprint" if is_preprint else "article",
        "sources": sources, "first_seen_at": first_seen,
    }


# ------------------------------------------------------------------ chemistry filter plumbing
def classify_text(c: Cand) -> str:
    """Best available abstract-like text for the keyword classifier (OpenAlex > Crossref > feed teaser)."""
    for t in ((c.oa.abstract if c.oa else None), (c.cr.abstract if c.cr else None),
              (c.feed.description if c.feed else None)):
        if t and len(t.strip()) >= 40:
            return t
    return (c.existing or {}).get("abstract") or ""


def load_excluded(path) -> dict[str, dict]:
    txt = read_text(path)
    try:
        d = json.loads(txt or "{}")
        return d if isinstance(d, dict) else {}
    except ValueError:
        return {}


def save_excluded(path, excluded: dict[str, dict], cutoff: str) -> None:
    kept = {d: v for d, v in sorted(excluded.items()) if (v.get("date") or "9999") >= cutoff}
    atomic_write_text(path, json.dumps(kept, ensure_ascii=False, indent=1) + "\n")


def page_due(doi: str, paper_date: str, attempts: dict[str, str], now: dt.datetime) -> bool:
    """Fetch the landing page? Never tried: yes. Tried without an image: again every PAGE_RETRY_HOURS while the paper
    is younger than PAGE_RETRY_DAYS (the first visit can come before the figures are online)."""
    last = attempts.get(doi)
    if not last:
        return True
    if paper_date < (now.date() - dt.timedelta(days=PAGE_RETRY_DAYS)).isoformat():
        return False
    try:
        t = dt.datetime.fromisoformat(last.replace("Z", "+00:00"))
    except ValueError:
        return True
    return now - t >= dt.timedelta(hours=PAGE_RETRY_HOURS)


def acs_fill(client: HttpClient, j: Journal, cands: dict[str, Cand], existing: dict[str, dict],
             attempts: dict[str, str], now: dt.datetime, notes: list[str]) -> int:
    """TOC graphics from ACS's image CDN (acscdn) for papers the ASAP feed did not give one, newest first; a paper whose
    images are not online yet is tried again like a page (`page_due`, key `acs:<doi>`)."""
    todo: dict[str, str] = {}
    for doi, c in cands.items():
        if not (c.existing and c.existing["toc_image_url"]) and not (c.feed and c.feed.images):
            todo[doi] = c.existing["date"] if c.existing else now.date().isoformat()
    for doi, p in existing.items():
        if p["journal"] == j.id and doi not in todo and doi not in cands and not p["toc_image_url"]:
            todo[doi] = p["date"]
    dois = sorted((d for d in todo if acscdn.image_base(j.id, d) and page_due("acs:" + d, todo[d], attempts, now)),
                  key=lambda d: todo[d], reverse=True)
    found = 0
    for n, doi in enumerate(dois):
        if n >= ACS_CDN_PER_RUN:
            notes.append(f"acs cdn cap {ACS_CDN_PER_RUN} reached ({len(dois) - n} left)")
            break
        url, transient = acscdn.toc_image(client, j.id, doi)
        if not transient:
            attempts["acs:" + doi] = iso_z(now)
        if url:
            found += 1
            if doi in cands:
                cands[doi].cdn_image = url
            else:
                cands[doi] = Cand(doi, existing=existing[doi], cdn_image=url)
    return found


def pmc_fill(client: HttpClient, j: Journal, cands: dict[str, Cand], existing: dict[str, dict],
             attempts: dict[str, str], now: dt.datetime, notes: list[str]) -> int:
    """Graphical abstracts from PubMed Central for papers still without an image (new and stored), newest first.
    `attempts["pmc:<doi>"]` spaces the lookups PMC_RETRY_HOURS apart (deposits arrive 1-2 weeks after publication)."""
    def due(doi):
        last = attempts.get("pmc:" + doi)
        if not last:
            return True
        try:
            return now - dt.datetime.fromisoformat(last.replace("Z", "+00:00")) >= dt.timedelta(hours=PMC_RETRY_HOURS)
        except ValueError:
            return True

    todo: dict[str, str] = {}
    for doi, c in cands.items():
        has = (c.existing and c.existing["toc_image_url"]) or c.cdn_image or (c.feed and c.feed.images) or (
            c.page and c.page.ok and (c.page.og_image or c.page.figure_imgs))
        if not has:
            todo[doi] = c.existing["date"] if c.existing else now.date().isoformat()
    for doi, p in existing.items():
        if p["journal"] == j.id and doi not in todo and doi not in cands and not p["toc_image_url"]:
            todo[doi] = p["date"]
    dois = sorted((d for d in todo if due(d)), key=lambda d: todo[d], reverse=True)[:PMC_LOOKUPS_PER_RUN]
    if not dois:
        return 0
    ids, err = pmc.pmcids(client, dois)
    if err:
        notes.append(f"pmc: {err}")
        return 0
    found = 0
    for doi in dois:
        if doi not in ids:
            attempts["pmc:" + doi] = iso_z(now)
    for n, doi in enumerate(d for d in dois if d in ids):
        if n >= PMC_PAGES_PER_RUN:
            notes.append(f"pmc page cap {PMC_PAGES_PER_RUN} reached")
            break
        url, transient = pmc.fetch_image(client, ids[doi])
        if not transient:
            attempts["pmc:" + doi] = iso_z(now)
        if url:
            found += 1
            if doi in cands:
                cands[doi].pmc_image = url
            else:
                cands[doi] = Cand(doi, existing=existing[doi], pmc_image=url)
    return found


# ------------------------------------------------------------------ per-journal pipeline
def process_journal(
    j: Journal, pub: Publisher, client: HttpClient, existing: dict[str, dict], attempts: dict[str, str],
    *, now: dt.datetime, days: int, retention: int, use_openalex: bool, use_pages: bool, max_pages: int,
    excluded: dict[str, dict] | None = None, clog: list[dict] | None = None, crossref_budget: float = CROSSREF_BUDGET_S,
) -> JournalStats:
    st = JournalStats(j.id)
    t0 = time.monotonic()
    excluded = {} if excluded is None else excluded
    clog = [] if clog is None else clog
    since = (now.date() - dt.timedelta(days=days)).isoformat()
    retention_cutoff = (now.date() - dt.timedelta(days=retention)).isoformat()
    chem = j.scope == "chemistry"
    recheck_cutoff = (now.date() - dt.timedelta(days=CHEM_RECHECK_DAYS)).isoformat()

    if pub.page_fetch:  # a related article's thumbnail taken for this paper's figure: drop it, fetch the page again
        wrong = [d for d, p in existing.items() if p["journal"] == j.id and foreign_figure(p["toc_image_url"], d)]
        for d in wrong:
            existing[d]["toc_image_url"] = existing[d]["image_source"] = None
            attempts.pop(d, None)
        if wrong:
            st.notes.append(f"{len(wrong)} wrong figures dropped")

    feed = discover_feed(client, j, pub, st.notes) if "rss" in pub.discovery and j.rss else []
    crw = discover_crossref(client, j, since, st.notes, crossref_budget) if "crossref" in pub.discovery else []

    cands: dict[str, Cand] = {}
    for w in feed:
        if w.doi:
            c0 = cands.setdefault(w.doi, Cand(w.doi))
            c0.feed = c0.feed or w
    for w in crw:
        if w.doi:
            cands.setdefault(w.doi, Cand(w.doi)).cr = w

    # feed items the Crossref window query did not return (issue articles, older items): look them up by DOI so the
    # online date / abstract / page range come from Crossref
    missing = [d for d, c in cands.items() if c.cr is None and d not in existing
               and (excluded.get(d) or {}).get("basis") in (None, "kw")]
    if missing and "crossref" in pub.discovery:
        found, err = crossref.fetch_by_dois(client, missing)
        if err:
            st.notes.append(f"crossref by DOI: {err}")
        for d, w in found.items():
            if d in cands:
                cands[d].cr = w

    # exclusion (non-research content) + date window + remembered chemistry exclusions
    for doi in list(cands):
        c = cands[doi]
        c.existing = existing.get(doi)
        title = best_title(c)
        if exclusion_reason(title, doi, c.cr.type if c.cr else None) or journal_rule_reason(
                j.id, pub.id, doi, title, c.cr.abstract if c.cr else None, c.cr.page if c.cr else None,
                c.cr is not None, c.feed.description if c.feed else None):
            st.excluded += 1
            del cands[doi]
            continue
        if not c.existing:
            date, _, _ = choose_date(date_candidates(c), now)
            if date < retention_cutoff or date < since:
                del cands[doi]
                continue
            prev = excluded.get(doi) if chem else None
            if prev and not (prev.get("basis") == "kw" and (prev.get("date") or "") >= recheck_cutoff):
                st.chem_excluded += 1      # remembered: decided by OpenAlex/page, or too old to flip
                del cands[doi]
    st.candidates = len(cands)
    fresh = set(cands)

    # stored papers of this journal that still miss something: recent ones for metadata; for page-image publishers
    # also older ones whose page was never tried (archive backfills stop at the page cap)
    lookback = (now.date() - dt.timedelta(days=ENRICH_LOOKBACK_DAYS)).isoformat()
    for doi, p in existing.items():
        if p["journal"] != j.id or doi in cands:
            continue
        recent = p["date"] >= lookback
        no_image = pub.page_fetch and not p["toc_image_url"]
        if (recent and (not p["topics"] or not p["abstract"] or no_image)) or (
                no_image and use_pages and page_due(doi, p["date"], attempts, now)):
            cands[doi] = Cand(doi, existing=p)

    if use_openalex:
        todo = [d for d, c in cands.items() if not (c.existing and c.existing["topics"])]
        if todo:
            found, err = openalex.fetch_by_dois(client, todo)
            if err:
                st.notes.append(f"openalex: {err}")
            for d, w in found.items():
                if d in cands:
                    cands[d].oa = w

    # chemistry filter (generalists), BEFORE any page fetch
    decisions: dict[str, chemfilter.Decision] = {}
    if chem:
        for doi in list(cands):
            c = cands[doi]
            if c.existing:
                continue  # already published earlier = kept before
            d = chemfilter.classify(best_title(c), classify_text(c), c.oa.primary_field if c.oa else None,
                                    c.oa.primary_subfield if c.oa else None)
            decisions[doi] = d
            clog.append({"doi": doi, "journal": j.id, "title": best_title(c)[:160], **d.to_dict()})
            if d.keep:
                excluded.pop(doi, None)
            else:
                date, _, _ = choose_date(date_candidates(c), now)
                excluded[doi] = {"journal": j.id, "date": date, "basis": d.basis, "reason": d.reason, "score": d.score}
                st.chem_excluded += 1
                del cands[doi]

    if use_pages and pub.page_fetch:
        n = 0
        for doi, c in sorted(cands.items(), key=lambda kv: (kv[0] in attempts, kv[0])):  # never-tried pages first
            if n >= max_pages:
                st.notes.append(f"page cap {max_pages} reached")
                break
            if (c.existing and c.existing["toc_image_url"]) or not page_due(
                    doi, c.existing["date"] if c.existing else now.date().isoformat(), attempts, now):
                continue
            info = fetch_page(client, doi)
            n += 1
            c.page = info
            if not info.transient:
                attempts[doi] = iso_z(now)
            d = decisions.get(doi)
            if chem and d and d.basis == "kw" and info.ok and chemfilter.subjects_decision(info.subjects) is False:
                clog.append({"doi": doi, "journal": j.id, "title": best_title(c)[:160], "keep": False,
                             "basis": "page", "reason": "nature subjects: " + "; ".join(info.subjects[:4]),
                             "score": d.score, "evidence": []})
                date, _, _ = choose_date(date_candidates(c), now)
                excluded[doi] = {"journal": j.id, "date": date, "basis": "page",
                                 "reason": "nature subjects: " + "; ".join(info.subjects[:4]), "score": d.score}
                st.chem_excluded += 1
                del cands[doi]
        st.pages_fetched = n

    if use_pages and j.id in acscdn.JOURNALS:
        found = acs_fill(client, j, cands, existing, attempts, now, st.notes)
        if found:
            st.notes.append(f"acs cdn images {found}")

    if use_pages and pub.pmc_images:
        found = pmc_fill(client, j, cands, existing, attempts, now, st.notes)
        if found:
            st.notes.append(f"pmc images {found}")

    for doi, c in cands.items():
        merged = merge_paper(c.existing, build_record(c, j, pub, now))
        if c.existing is None:
            st.new += 1
        elif merged != c.existing:
            st.updated += 1
        existing[doi] = merged
        if doi in fresh:
            st.with_image += bool(merged["toc_image_url"])
            st.with_abstract += bool(merged["abstract"])
    st.seconds = time.monotonic() - t0
    return st


def summary_table(results: list[JournalStats], existing: dict[str, dict]) -> str:
    """Per-journal table over what is now stored (papers, % image / abstract / topics) plus run counters."""
    rows = []
    for st in results:
        ps = [p for p in existing.values() if p["journal"] == st.id]
        n = len(ps)
        pct = lambda f: f"{100 * sum(1 for p in ps if f(p)) / n:3.0f}%" if n else "  - "
        rows.append((st.id, n, st.new, pct(lambda p: p["toc_image_url"]), pct(lambda p: p["abstract"]),
                     pct(lambda p: p["topics"]), st.excluded, st.chem_excluded, st.pages_fetched,
                     f"{st.seconds:.0f}s", "; ".join(st.notes)))
    hdr = ("journal", "papers", "new", "image", "abstr", "topics", "excl", "chem-excl", "pages", "time", "notes")
    widths = [max(len(str(r[i])) for r in rows + [hdr]) for i in range(len(hdr) - 1)]
    line = lambda r: "  ".join(str(v).ljust(w) if i == 0 else str(v).rjust(w) for i, (v, w) in enumerate(zip(r, widths))) \
        + ("  " + r[-1] if r[-1] else "")
    return "\n".join([line(hdr), *[line(r) for r in rows]])


def load_backfill(path) -> dict[str, str]:
    """{journal id: earliest date its Crossref discovery has covered}."""
    txt = read_text(path)
    try:
        d = json.loads(txt) if txt else {}
    except ValueError:
        d = {}
    return {k: v for k, v in d.items() if isinstance(k, str) and isinstance(v, str)} if isinstance(d, dict) else {}


def backfill_queue(journal_ids: list[str], by_id: dict, backfilled: dict[str, str], existing: dict[str, dict],
                   retention: int, now: dt.datetime) -> list[str]:
    """Journals whose archive window was never discovered in full (new journals, a longer archive_days),
    the ones missing the longest stretch of their archive first."""
    earliest: dict[str, str] = {}
    for p in existing.values():
        jid, d = p.get("journal"), p.get("date") or ""
        if jid and d and (jid not in earliest or d < earliest[jid]):
            earliest[jid] = d
    today = now.date().isoformat()
    gap: dict[str, int] = {}
    out = []
    for jid in journal_ids:
        want = (now.date() - dt.timedelta(days=by_id[jid].retention(retention))).isoformat()
        done = backfilled.get(jid)
        if done is None or done > want:
            # tolerate the daily drift: a window covered up to 2 days later is still "done"
            if done is not None and (dt.date.fromisoformat(done) - dt.date.fromisoformat(want)).days <= 2:
                continue
            out.append(jid)
            gap[jid] = (dt.date.fromisoformat(earliest.get(jid, today)) - dt.date.fromisoformat(want)).days
    return sorted(out, key=lambda jid: (-gap[jid], journal_ids.index(jid)))


def run(
    out_dir, journal_ids: list[str], *, days: int = 7, retention: int = 90, use_openalex: bool = True,
    use_pages: bool = True, max_pages: int = 100, client: HttpClient | None = None,
    journals_path=None, state_dir=None, now: dt.datetime | None = None, cache_ttl: float = 3600,
    log=print, crossref_budget: float = CROSSREF_BUDGET_S, explain: bool = False,
) -> list[JournalStats]:
    now = (now or dt.datetime.now(dt.timezone.utc)).replace(microsecond=0)
    journals = load_journals(journals_path)
    pubs = load_publishers(journals_path)
    by_id = {j.id: j for j in journals}
    unknown = [i for i in journal_ids if i not in by_id]
    if unknown:
        raise SystemExit(f"unknown journal id(s): {', '.join(unknown)}")
    client = client or HttpClient(ttl=cache_ttl)
    sdir = Path(state_dir or PIPELINE_ROOT / "state")
    state_path = sdir / "page_attempts.json"
    attempts = load_attempts(state_path)
    excluded = load_excluded(sdir / "excluded.json")
    clog: list[dict] = []
    existing = load_existing(out_dir)
    for d in [d for d, p in existing.items() if exclusion_reason(p.get("title"), d)]:  # rules added later
        del existing[d]
    backfill_path = sdir / "backfill.json"
    backfilled = load_backfill(backfill_path)
    todo = backfill_queue(journal_ids, by_id, backfilled, existing, retention, now)[:BACKFILL_PER_RUN]

    results = []
    for jid in journal_ids:
        j = by_id[jid]
        pub = pubs.get(j.publisher) or Publisher(j.publisher)
        jret = j.retention(retention)
        jdays = jret if jid in todo else days
        t0 = time.monotonic()
        try:
            st = process_journal(j, pub, client, existing, attempts, now=now, days=jdays, retention=jret,
                                 use_openalex=use_openalex, use_pages=use_pages, max_pages=max_pages,
                                 excluded=excluded, clog=clog, crossref_budget=crossref_budget)
        except Exception as e:  # one journal failing never stops the run
            st = JournalStats(jid, seconds=time.monotonic() - t0)
            st.notes.append(f"FAILED {type(e).__name__}: {str(e)[:120]}")
            traceback.print_exc()
        if jid in todo:
            failed = any(n.startswith(("FAILED", "crossref: HTTP", "crossref: invalid")) for n in st.notes)
            st.notes.append(f"backfill {jret} d" + (" failed, retry next run" if failed else ""))
            if not failed:
                backfilled[jid] = (now.date() - dt.timedelta(days=jret)).isoformat()
        log(st.line())
        results.append(st)
    if todo:
        atomic_write_text(backfill_path, json.dumps(backfilled, indent=1, sort_keys=True) + "\n")
    if use_pages:
        save_attempts(state_path, attempts)
    save_excluded(sdir / "excluded.json", excluded, (now.date() - dt.timedelta(days=retention)).isoformat())
    if clog:
        atomic_write_text(sdir / "chemfilter_log.jsonl", "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in clog))
        if explain:
            for r in clog:
                log(f"  {'KEEP' if r['keep'] else 'DROP'} {r['journal']:<9} {r['reason'][:60]:<60} {r['title'][:70]}")
    stats = write_output(out_dir, existing, journals, retention, now)
    log("")
    log(summary_table(results, existing))
    log(f"wrote {stats['files_written']} day file(s); {stats['papers']} papers over {stats['days']} days "
        f"(dropped {stats['dropped']} past retention)")
    return results


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="paperreels_pipeline.ingest", description=__doc__.split("\n")[0])
    ap.add_argument("--out", required=True, help="output data folder (index.json + papers/)")
    ap.add_argument("--journals", default=",".join(DEFAULT_JOURNALS), help="comma-separated journal ids, or 'all'")
    ap.add_argument("--days", "--since-days", dest="days", type=int, default=7,
                    help="Crossref lookback in days (use e.g. 30 for the first/backfill run)")
    ap.add_argument("--retention", type=int, default=90, help="drop papers older than this many days")
    ap.add_argument("--no-openalex", action="store_true")
    ap.add_argument("--no-pages", action="store_true", help="never fetch landing pages")
    ap.add_argument("--max-pages", type=int, default=100, help="max landing-page fetches per journal per run")
    ap.add_argument("--cache-ttl", type=float, default=3600, help="HTTP cache TTL in seconds (default 1 h)")
    ap.add_argument("--crossref-budget", type=float, default=CROSSREF_BUDGET_S,
                    help="time budget (s) for Crossref paging per journal")
    ap.add_argument("--explain", action="store_true", help="print every chemistry-filter decision with its reason")
    ap.add_argument("--journals-file", default=None, help="alternative journals.yaml")
    ap.add_argument("--state-dir", default=None, help="folder for state files (default pipeline/state)")
    a = ap.parse_args(argv)
    ids = [i.strip() for i in a.journals.split(",") if i.strip()]
    if ids == ["all"]:
        ids = [j.id for j in load_journals(a.journals_file)]
    run(a.out, ids, days=a.days, retention=a.retention, use_openalex=not a.no_openalex, use_pages=not a.no_pages,
        max_pages=a.max_pages, journals_path=a.journals_file, state_dir=a.state_dir, cache_ttl=a.cache_ttl,
        crossref_budget=a.crossref_budget, explain=a.explain)
    return 0


if __name__ == "__main__":
    sys.exit(main())
