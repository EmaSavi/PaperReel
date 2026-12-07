# PaperReels API

FastAPI + SQLAlchemy. Contract: [`../docs/api.md`](../docs/api.md). SQLite in dev, Postgres (Neon) in production.

## Run (dev, zero config)

```powershell
cd api
uv run uvicorn app.main:app --reload --port 8000
uv run pytest -q                      # tests: temp SQLite DB, no network
uv run python -m app.admin invite --count 5 --note "Marco"   # prints PR-XXXX-XXXX codes
uv run python -m app.admin users
```

First start creates `paperreels.db`, `.imgcache/` and `.secret_key` (a generated dev key, so stored login
codes survive restarts; all three are gitignored). Docs UI: http://localhost:8000/api/docs.

Windows note: very long project paths can make native wheels fail to load (`DLL load failed ... too long`).
If so, point uv at a short venv: `$env:UV_PROJECT_ENVIRONMENT = "$env:LOCALAPPDATA\PaperReels\api-venv"` (scripts/dev.ps1 does this automatically).

## Environment

| Var | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./paperreels.db` | `postgres://` / `postgresql://` URLs are rewritten to `postgresql+psycopg://` |
| `SECRET_KEY` | dev: generated into `api/.secret_key` | HMAC pepper + key for the encrypted login code. **Required** when `ENV=production`; changing it invalidates all codes/tokens |
| `ENV` | – | `production` = refuse to start without `SECRET_KEY` |
| `ADMIN_TOKEN` | unset | enables `/api/admin/*` (header `X-Admin-Token`) |
| `CORS_ORIGINS` | `http://localhost:5173` | comma-separated |
| `IMG_CACHE_DIR` | `./.imgcache` | image proxy cache (3-day TTL, 300 MB LRU cap) |
| `IMG_ALLOWED_HOSTS` | – | extra image hosts (comma-separated; `*.example.com` matches subdomains) |
| `TRUST_PROXY` | – | `1` = take the client IP for rate limiting from the first `X-Forwarded-For` entry (only behind a proxy that sets it) |

## Deploy on Render

- Root directory `api`, build command `pip install uv && uv sync --frozen --no-dev` (or let Render's native Python
  build use `uv`), start command:
  `uv run --no-dev uvicorn app.main:app --host 0.0.0.0 --port $PORT`
- Env: `ENV=production`, `SECRET_KEY` (e.g. `python -c "import secrets;print(secrets.token_urlsafe(48))"`),
  `DATABASE_URL` from Neon (`postgresql://user:pass@host/db?sslmode=require`), `ADMIN_TOKEN`,
  `CORS_ORIGINS=https://<your-web-origin>`, `TRUST_PROXY=1`.
- Tables are created at startup. Create invites from the Render shell (`uv run python -m app.admin invite --count 3`)
  or with `POST /api/admin/invites`.
- Render's disk is ephemeral: the image cache is just a cache and is rebuilt as needed. The free tier sleeps when
  idle (first request after a pause is slow).
