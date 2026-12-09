# Static feed data format (v1)

The ingest pipeline writes plain JSON files; the web app only reads them (GitHub Pages in production,
`web/public/data/` in development). All dates are ISO `YYYY-MM-DD` (UTC); timestamps ISO 8601 UTC.

## `data/index.json`

```json
{
  "version": 1,
  "generated_at": "2026-12-07T14:00:00Z",
  "retention_days": 90,
  "journals": [
    {"id": "jacs", "name": "Journal of the American Chemical Society", "abbrev": "J. Am. Chem. Soc.",
     "publisher": "acs", "accent": "#E8A33D", "default": true}
  ],
  "days": [
    {"date": "2026-12-07", "file": "papers/2026-12-07.json", "count": 42, "journals": ["angew", "jacs"], "updated_at": "2026-12-07T14:00:00Z"}
  ]
}
```

`days` is sorted newest first and lists only days that have at least one paper.

## `data/papers/YYYY-MM-DD.json`

An array of `Paper`, sorted by `online_at` descending. A paper lives in exactly one day file:
the day of `date`.

```ts
interface Paper {
  doi: string;              // lower-case, no "https://doi.org/" prefix. Unique key.
  title: string;            // plain text (HTML/MathML stripped, entities decoded; keep sub/sup as Unicode where trivial)
  journal: string;          // journal id from journals.yaml
  date: string;             // "online" date YYYY-MM-DD: first of feed pubDate, Crossref published-online,
                            //   Crossref created; NEVER an issue/print date in the future
  online_at: string;        // ISO timestamp used for "newest" sorting (same sources as `date`)
  authors: string[];        // full names in order, e.g. ["Jane Q. Smith", "Li Wei"]
  abstract: string | null;  // plain text, at most 3000 chars (cut at a sentence end)
  keywords: string[];       // free keywords (OpenAlex keywords, publisher keywords), lower-case, deduped
  topics: string[];         // OpenAlex topic display names (may be empty when OpenAlex lags)
  toc_image_url: string | null;  // absolute https URL of the graphical abstract, hotlinked
  image_source: "rss" | "page" | "pmc" | "cdn" | null;  // pmc: PubMed Central copy; cdn: ACS image CDN
  url: string;              // https://doi.org/<doi>
  type: "article" | "preprint";
  sources: string[];        // which sources contributed, e.g. ["rss","crossref","openalex"]
  first_seen_at: string;    // when our pipeline first saw it (ISO), for debugging/merging
}
```

Rules:
- Merging is by DOI; later runs may *fill* empty fields (abstract, topics, image) but never blank them.
- Files are the pipeline state: each run loads existing day files, merges, rewrites changed days and
  drops papers older than `retention_days`, or than the journal's `archive_days` when a journal entry has one
  (low-volume journals kept longer, e.g. Org. Synth. 1095 days).
- Backfill: the first time a journal is ingested (or its archive gets longer), Crossref discovery runs once over
  its whole archive window; `pipeline/state/backfill.json` records what is done. At most 4 journals per run.
- Page images (Nature, Science): every stored paper without an image whose page was never tried gets a page fetch,
  whatever its age (within the page cap per run); a page without an image is fetched again every 12 h while the
  paper is younger than 10 days (new articles get their figures later). `pipeline/state/page_attempts.json` keeps
  the last try per DOI. Springer Nature thumbnails of other articles (related content, `art%3A<other doi>`) are
  never taken as the paper's figure.
- ACS CDN images (JACS, Org. Lett., ACS Cent. Sci.): papers the ASAP feed gave no image get the highest-numbered
  image of the article from `acs.silverchair-cdn.com/.../pap/<doi>/1/<ja|ol|oc><n>_NNNN.png|svg` (images only, no
  pages; 50 papers per journal and run, newest first; retried every 12 h while younger than 10 days, key `acs:<doi>`).
- PMC images (every publisher): papers still without an image are looked up in PubMed Central (NCBI ID converter,
  then the article's file list in the AWS Open Data bucket `pmc-oa-opendata`); the open-access ones get the
  graphical abstract (`…-ga.webp`, latest version), hotlinked from the bucket. Not yet deposited: asked again after
  24 h (`page_attempts.json`, key `pmc:<doi>`). Chem. Sci. is fully open access (deposit 1–2 weeks after publication).
- `date` prefers Crossref published-online (ChemRxiv: `posted`) over the feed pubDate, because some feeds
  (Wiley issue articles, ACS currentIssue) carry the issue date.
- Generalist journals (`scope: chemistry`) only contain papers that passed the chemistry filter; Nature = research
  papers (`10.1038/s41586-…`) only; Science = Research Articles / Reports / Reviews only.
- Non-research items (editorials, news `10.1038/d41586-…`, corrections/errata, "Issue Information",
  cover art, retraction notes) are excluded.
