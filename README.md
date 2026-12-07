# PaperReels

Doomscroll the newest chemistry papers: a mobile-first web app with one paper per full-screen card,
graphical abstract first. No install: open the link (it can also be added to the home screen as an app).

```
journals.yaml   journal catalog + per-publisher source strategy
pipeline/       Python (uv): Phase 0 probe + ingest pipeline → static JSON
web/            React + Vite + TypeScript app (reads the static JSON, syncs via the API)
api/            FastAPI: invite-code login, sync, image proxy (SQLite locally, Postgres in prod)
docs/           phase0-strategy.md, data-format.md, api.md
scripts/dev.ps1 one-command local start
```

## Run locally (Windows PowerShell)

Requirements: Node 20+, uv (Python is managed by uv). No Docker needed.

```powershell
./scripts/dev.ps1                 # ingest (first time only) + API + dev server on the LAN
./scripts/dev.ps1 -Refresh        # fetch new papers before starting
./scripts/dev.ps1 -Refresh -Journals jacs,angew,chemsci -Days 3   # default: all journals, 7 days
./scripts/dev.ps1 -NoApi          # no API: the app works on-device only (no login/sync)
./scripts/dev.ps1 -Sample         # UI only, with generated sample data, no network
```

The web dev server proxies `/api` to the API on 127.0.0.1:8000, so a phone only needs port 5173.
On a very deep folder path the script keeps the API virtualenv in `%LOCALAPPDATA%\PaperReels\api-venv`
(native Python wheels fail to load from long Windows paths).

Optional environment variables:

| Variable | Used by | Purpose |
|---|---|---|
| `CONTACT_EMAIL` | pipeline | Crossref polite pool (sent only to api.crossref.org / api.openalex.org) |
| `OPENALEX_API_KEY` | pipeline | optional free OpenAlex key (higher daily budget) |
| `VITE_DATA_URL` | web | where the app loads data from (default `./data`) |
| `VITE_API_URL` | web | API base URL (default `/api`) |
| `DATABASE_URL`, `SECRET_KEY`, `ADMIN_TOKEN`, `CORS_ORIGINS` | api | see `docs/api.md` (local defaults: SQLite file + generated key) |

Open:
- **Computer**: http://localhost:5173
- **Phone (iPhone / Android, same Wi-Fi)**: `http://<PC-IP>:5173` — the script prints the address.
  The first time, Windows may ask to allow Node.js through the firewall: allow it on *private* networks.

## Accounts (invite code + name)

Create invite codes for friends (each works once):

```powershell
cd api; $env:UV_PROJECT_ENVIRONMENT="$env:LOCALAPPDATA\PaperReels\api-venv"
uv run python -m app.admin invite --count 5 --note friends
uv run python -m app.admin users
```

In the app: Filters → Account → *I have an invite code* (code + username + password). On other devices:
*Log in* with username and password. The app also shows a personal recovery code once: with it you can
log in if you forget the password (*Use your personal code*). Codes ignore case, spaces and dashes.
Accounts made before passwords existed are asked to set a username and password (the Account sheet
opens by itself once per session). The Account sheet shows your username (change it or the password,
with the current password), lists your devices (remove a lost one), can rotate the recovery code, and
logs out (keeping or clearing local data). Admins also see every account (last access, devices, saved
papers, who invited them) and can delete one.

Sync: saved papers, not-interested, seen, named feeds, active feed and settings. It runs at start,
when the app comes back to the foreground, ~3 s after a change, every 5 min and on *Sync now*;
conflicts resolve per item (latest change wins). The app keeps working offline and catches up later.

## Controls

- Phone: swipe up/down = next/previous paper · tap = abstract · double-tap = save ·
  swipe left = not interested (Undo in the toast) · pull down on the first card = refresh ·
  drag a sheet down by its handle to close it ·
  action row: save, not interested, share, copy DOI; Open = article via doi.org.
- Desktop: wheel/trackpad, ↑/↓ or j/k, Space = abstract, S = save, X = not interested,
  C = copy DOI, O = open, Esc = close.
- Filters (top-right): journals (none selected = default journals; ChemRxiv and generalists are opt-in),
  date range, include/exclude keywords (English; `photoredox*` wildcard; dashes normalised),
  authors/groups to follow, only-with-image, sort (newest / newest with images first / random).
  Save a filter set as a named feed; switch feeds from the chip row.
- Saved (bookmark icon, `#/saved`): search, remove, export BibTeX/RIS. Available offline.
- Seen papers (≥ 1.5 s on screen) and dismissed ones are hidden next time the feed is built.
- Images load straight from the publisher; if one fails, the app retries once through the API's
  image proxy (allow-listed publisher hosts only), then shows a generated card.
- Add to home screen (Safari: Share → Add to Home Screen; Chrome: menu → Install app) for a
  full-screen app. The offline cache (service worker) is active in production builds only.

## Deploy (free: GitHub Pages + Actions, Render, Neon)

- **Site and feed** (`.github/workflows/feed.yml`): every hour GitHub Actions fetches new papers,
  stores the feed data and pipeline state on the `data` branch (one commit, no history), builds the
  app and publishes it to GitHub Pages (`https://<user>.github.io/<repo>/`). It also rebuilds on
  every push to `main`; *Actions → feed → Run workflow* with `days = 30` does a backfill.
  Repo settings: Pages → Source = *GitHub Actions*; secret `CONTACT_EMAIL` (and optional
  `OPENALEX_API_KEY`); variable `API_URL` = `https://<render-service>.onrender.com/api`.
- **Database**: a free Neon Postgres project; copy its connection string.
- **API** (`render.yaml`): Render → New → Blueprint → this repo. Paste `DATABASE_URL` (Neon) and
  `CORS_ORIGINS` (`https://<user>.github.io`). `SECRET_KEY` and `ADMIN_TOKEN` are generated by
  Render: never change `SECRET_KEY` afterwards (it signs every login code).
  The free instance sleeps after 15 min without traffic; the first request then takes ~1 min
  (the app shows "Offline" meanwhile and syncs when it is back).
- **Invites in production** (asks for the `ADMIN_TOKEN` shown in Render → service → Environment):

  ```powershell
  ./scripts/invite.ps1 -Api https://<render-service>.onrender.com -Count 3 -Note friends
  ./scripts/invite.ps1 -Api https://<render-service>.onrender.com -Users
  ```

## Tests

```powershell
cd pipeline; uv run pytest -q
cd web; npm test; npm run build
cd api; $env:UV_PROJECT_ENVIRONMENT="$env:LOCALAPPDATA\PaperReels\api-venv"; uv run pytest -q
```

## Status

- Phase 0 – source probe: done (`docs/phase0-strategy.md`).
- Phase 1 – MVP: ingest, vertical feed, journal and date filters.
- Phase 2: all 20 journals (chemistry filter for Nature, Science, Nat. Commun., Chem), keyword/author
  filters, saved + BibTeX/RIS, seen/dismissed, named feeds, gestures.
- Phase 3: API (invite login, sync, image proxy), account UI, cross-device sync, PWA (installable,
  offline shell + saved papers), pull-to-refresh and sheet gestures.
- Next: Phase 4 (deploy: GitHub Pages + Actions cron for the feed, Render + Neon for the API).
