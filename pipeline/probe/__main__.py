"""CLI: uv run python -m probe [--only jacs,angew] [--n 20] [--page-samples 3] [--image-samples 3] [--days 30] [--out probe/out]"""
from __future__ import annotations

import argparse
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from paperreels_pipeline.config import load_journals
from paperreels_pipeline.http import HttpClient

from .report import write_all
from .runner import Options, log, probe_journal

DEFAULT_OUT = Path(__file__).resolve().parent / "out"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="probe", description="PaperReels Phase 0 source probe")
    ap.add_argument("--only", help="comma-separated journal ids")
    ap.add_argument("--n", type=int, default=20, help="works/items per source")
    ap.add_argument("--page-samples", type=int, default=3)
    ap.add_argument("--image-samples", type=int, default=3)
    ap.add_argument("--days", type=int, default=30)
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--journals", help="path to journals.yaml (default: repo root)")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--no-cache", action="store_true", help="bypass the on-disk cache")
    args = ap.parse_args(argv)

    journals = load_journals(args.journals)
    if args.only:
        want = [x.strip() for x in args.only.split(",") if x.strip()]
        unknown = set(want) - {j.id for j in journals}
        if unknown:
            print(f"unknown journal ids: {sorted(unknown)}", file=sys.stderr)
            return 2
        journals = [j for j in journals if j.id in want]
    opts = Options(n=args.n, page_samples=args.page_samples, image_samples=args.image_samples, days=args.days)
    client = HttpClient(use_cache=not args.no_cache)
    log(f"Probing {len(journals)} journal(s) with {args.workers} workers")

    results: dict[str, dict] = {}
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
        futs = {ex.submit(probe_journal, j, client, opts): j for j in journals}
        for f in as_completed(futs):
            j = futs[f]
            try:
                results[j.id] = f.result()
            except Exception as e:  # noqa: BLE001 - never stop the run
                log(f"[{j.id}] FATAL {type(e).__name__}: {e}")
                results[j.id] = {"id": j.id, "name": j.name, "publisher": j.publisher, "scope": j.scope,
                                 "errors": [f"fatal: {type(e).__name__}: {e}"], "recommendation": {}}
    ordered = [results[j.id] for j in journals]
    argv_str = "python -m probe " + " ".join(sys.argv[1:] if argv is None else argv)
    out = Path(args.out)
    write_all(ordered, argv_str.strip(), out)
    log(f"Wrote results.json, results.csv, report.md, gallery.html to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
