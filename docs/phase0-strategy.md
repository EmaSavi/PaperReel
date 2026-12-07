# Phase 0 – Source strategy per publisher

Probe run: 2026-12-07, 19 journals, 20 works per source, 3 landing pages and 3 images per journal.
Raw output: `pipeline/probe/out/` (report.md, results.csv, results.json, gallery.html).
Catalog check: `catalog-check.md`.

## Key findings

1. **Crossref is the freshest index.** Every DOI seen in the publisher feeds was already in Crossref
   (120/121 checked; ChemRxiv not sampled). OpenAlex lags for some publishers: Angewandte 1/10, Chem. Eur. J. 4/10, Nat. Commun. 0/8
   of the newest feed DOIs. OpenAlex `publication_date` is often the *issue* date (e.g. 2026-12-31 for
   JACS), so sorting by it does not give "newest online".
   → Discover new papers via **publisher feeds + Crossref** (`from-index-date`), enrich with
   **OpenAlex** (topics, keywords, author ids, abstract) when it catches up; re-enrich later.
2. **OpenAlex `mailto` is retired**; the polite pool was replaced by free API keys (optional; needed for
   cursor paging and higher daily budget). Crossref still uses `mailto` (polite pool: 3 req/s list,
   concurrency 3). The contact email is sent only to api.crossref.org / api.openalex.org.
3. **Landing pages**: ACS, Wiley, RSC and ChemRxiv answer 403 + Cloudflare challenge (also for a real
   browser on RSC image URLs). We never try to bypass these. nature.com and science.org pages are
   reachable (nature.com after a cookie redirect). Cell/Elsevier pages stop at a JS redirect
   (linkinghub.elsevier.com).
4. **Hotlinking works** (no Referer and foreign Referer) for every image source found: ACS
   (silverchair CDN, signed URLs with no expiry), Wiley, Springer Nature media, science.org.
   The backend image proxy stays as a fallback only.

## Strategy table

| Publisher | Journals | Discovery | TOC image | Abstract | Notes |
|---|---|---|---|---|---|
| ACS | jacs, orglett, joc, acscatal, acscentsci | `/rss/<code>/asap.xml` + Crossref | **RSS** (100% of items, `<img>` in description) | Crossref / OpenAlex (90–100%) | ASAP feeds only hold the last 4–10 items → poll often (1–2 h) and accumulate DOI→image. JACS `currentIssue.xml` (72 items, 68 images) as weekly catch-up. Papers missed by both → generated fallback. |
| Wiley | angew, adsc, chemeurj | `/feed/<eissn>/most-recent` (110–193 items) + Crossref | **RSS** (76–100%) | Crossref (85–95%), RSS description (99%) | Best source. OpenAlex lags days. |
| RSC | chemsci, orgchemfront, chemcomm | `pubs.rsc.org/rss/.../advanceAccess_*.xml` + Crossref | **Generated fallback** | OpenAlex / RSS description (100%) | No images in feeds; GA image endpoint and pages behind Cloudflare challenge. `feeds.rsc.org` fails TLS from this machine. Feeds are small (2–5 items) → Crossref is the main discovery source. |
| Springer Nature | natchem, natcatal, natsynth, nature, natcommun | `nature.com/<code>.rss` + Crossref | **Page `og:image`** (Figure/"Figa" on media.springernature.com); Nat. Commun. has no og:image → first figure `<img>` in the page | RSS description (natchem/natsynth 88%), else page `dc.description` | OpenAlex/Crossref abstracts mostly missing (Springer Nature restricts them). `nature.rss` mixes news (`d41586-…`) with research (`s41586-…`): keep research only, then chemistry filter. **Needs page fetch in production** (pending decision). |
| AAAS | science | `axatoc`/`etoc` feed + Crossref | **Page `og:image`** (`…-keyimage.gif`, a real per-article key image) | OpenAlex / Crossref (85%) | Chemistry filter required. **Needs page fetch in production** (pending decision). |
| Cell Press | chem | `cell.com/chem/inpress.rss` (53 items) + Crossref | **Generated fallback** | RSS description (98%) | DOI is not in Cell URLs (PII only) but the feed exposes it; OpenAlex very late and abstract-less. Pages blocked by Elsevier JS redirect. |
| Organic Syntheses | orgsyn (added 2026-12-07) | Crossref by e-ISSN 2333-3553 (print ISSN only returns pre-2015 records) | **Generated fallback** | none (procedures have no abstract in Crossref/OpenAlex) | No RSS. orgsyn.org article pages sit behind an "AntiHarvest" JavaScript check (HTTP 200, detected as bot wall): never bypassed. Crossref/OpenAlex list only the first author. ~2–4 procedures per month. |
| ChemRxiv | chemrxiv | Crossref prefix `10.26434` (+ OpenAlex) | **Generated fallback** | OpenAlex (100%) / Crossref (95%) | Public API returns Cloudflare 403 from here. |

## Coverage estimate (share of cards with a real TOC image)

- ACS + Wiley (8 journals, the bulk of organic chemistry volume): high, limited only by ACS ASAP
  turnover → to be measured in Phase 1 with frequent polling.
- Nature family + Science: high **if** page fetch is allowed in production, otherwise fallback.
- RSC, Chem, ChemRxiv: generated fallback (journal-coloured typographic card).

## Open decisions

1. Allow a light landing-page fetch in production for **nature.com and science.org only**
   (once per new DOI, ≥ 2 s between requests, cached, honest User-Agent without email)?
2. Polling frequency for ACS ASAP feeds (GitHub Actions: every 1–2 h for feeds, 6 h for Crossref/OpenAlex).
3. Chemistry filter for generalists (Nature, Science, Nat. Commun.): OpenAlex topics arrive late,
   so use page subjects (nature.com `dc.subject`) and a keyword classifier on title/abstract until
   OpenAlex catches up.
