# PaperReels pipeline

`paperreels_pipeline/` is the reusable core (config, cached/rate-limited HTTP, OpenAlex, Crossref,
RSS, ChemRxiv, landing-page metadata, hotlink checks). `probe/` is the Phase 0 source probe.

## Run (from this directory)

    uv sync
    uv run pytest -q
    uv run python -m probe --only chemsci --n 5 --page-samples 1 --image-samples 1   # smoke test
    uv run python -m probe                                                          # all journals
    uv run python -m probe --only jacs,angew --n 20 --page-samples 3 --image-samples 3 --days 30 --out probe/out

Extra flags: `--no-cache`, `--workers 8`, `--journals path/to/journals.yaml`.

Environment (optional, never written to any output): `CONTACT_EMAIL` (User-Agent + `mailto=` for
OpenAlex/Crossref), `OPENALEX_API_KEY` (`api_key=` for OpenAlex).

Outputs in `probe/out/`: `results.json`, `results.csv`, `report.md` (includes the recommendation
rules), `gallery.html` (open in a browser to eyeball the images).

HTTP responses are cached in `.cache/` (24 h TTL). Delete it or pass `--no-cache` to refetch.
Per-host limits: api.openalex.org 0.15 s, api.crossref.org 0.5 s, others 2 s, one request in flight per host.
Bot walls are reported as `blocked`; nothing tries to bypass them.

## Ingest (Phase 1)

Writes the static data described in `../docs/data-format.md` (`index.json` + `papers/YYYY-MM-DD.json`).
The day files are the state: each run loads them, merges (fill-only), rewrites changed days and drops
days older than the retention.

    uv run python -m paperreels_pipeline.ingest --out ../web/public/data         [--journals jacs,angew,chemsci | all] [--days 7 | --since-days 30] [--retention 90]         [--no-openalex] [--no-pages] [--max-pages 100] [--cache-ttl 3600] [--crossref-budget 300] [--explain]

First run / backfill: `--journals all --days 30 --max-pages 400` (about 13 min cold; later runs with `--days 7` take
under 2 minutes). Each journal runs in its own try/except (a failure is a note in the summary table, never a stop),
Crossref paging has a per-journal time budget, and a summary table is printed at the end.

Per journal: (1) discovery from feeds (first working feed; ACS also `currentIssue.xml`; Cell Press every feed) plus
Crossref `from-index-date` (ISSN; ChemRxiv: DOI prefix 10.26434, `posted-content`), merged by DOI; feed items not
returned by the Crossref window are looked up by DOI; (2) non-research items dropped (`textclean.py`: title/type rules,
Nature = `s41586` only, Science = abstract >= 500 chars and >= 3 pages, Cell interviews); (3) `date`/`online_at` =
Crossref published-online / posted (ChemRxiv) first, else feed pubDate, else Crossref created; future dates ignored,
issue/print dates never used (Wiley/ACS feed pubDates are issue dates); (4) OpenAlex enrichment by DOI; (5) chemistry
filter for `scope: chemistry` journals (nature, science, natcommun, chem), before any page fetch (see below);
(6) image per publisher strategy; (7) abstract by the publisher's order (capped at 3000 chars).

Chemistry filter (`chemfilter.py`, pure): (a) OpenAlex primary topic: field Chemistry / Chemical Engineering or a
chemistry subfield (Organic, Inorganic, Physical and Theoretical, Analytical, Electrochemistry, Catalysis, Polymers and
Plastics, Filtration and Separation, Colloid and Surface...) = keep; "soft" subfields (Materials Chemistry, Spectroscopy,
Biochemistry, Environmental Chemistry, batteries/energy, physics-flavoured ones) need keyword support (score >= 3.5, or
>= 6 for the physics/biology-flavoured ones); any other topic is dropped unless the keyword score is >= 6; (b) no OpenAlex
topic yet: weighted English keyword score on title + abstract (catalysis, enantio, synthesis, cross-coupling, C-H,
photoredox, polymer, MOF/COF, NMR, electrolyte... minus patients, mice, neurons, galaxy, climate, cancer, genome, qubit...),
keep at >= 4 (>= 3 when there is no abstract); (c) for kept nature.com papers the page's `dc.subject` terms can still
drop a keyword-kept paper whose subjects are clearly not chemistry. Decisions with reasons go to
`state/chemfilter_log.jsonl` (rewritten each run; `--explain` prints them); excluded DOIs are remembered in
`state/excluded.json` (keyword-based exclusions are re-evaluated for 14 days because OpenAlex topics lag; OpenAlex/page
based ones are final).

Landing pages are fetched only for `page_fetch: true` publishers and only for DOIs with prefix 10.1038 / 10.1126
(nature.com, science.org), once per DOI (`state/page_attempts.json`, commit it), 2 s apart, cached, no email in the
User-Agent. Bot walls are recorded as an attempt and never bypassed.

Modules: `ingest.py` (CLI + orchestration), `chemfilter.py`, `select.py` (date/image/abstract choice), `textclean.py`
(title cleaning, exclusions, per-journal rules), `store.py` (day files, merge, retention, index), `pagefetch.py`.
Known limitations: ACS ASAP feeds only hold a few items, so ACS papers found only via Crossref have no image
unless a later feed/currentIssue read lists them (poll often); RSC and Cell use generated cards (no image).
