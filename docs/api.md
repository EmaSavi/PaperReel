# PaperReels API (v1) — login + sync + image proxy

The feed itself stays static JSON (see data-format.md). The API only handles accounts, syncing the
user state that the web app keeps in `userdata.ts`, and an image proxy fallback. All routes live under
`/api` (the Vite dev server proxies `/api` → `http://127.0.0.1:8000`, so phones on the LAN use the same
origin; in production the web app gets the API base from `VITE_API_URL`).

Stack: FastAPI, SQLAlchemy 2 (or SQLModel), SQLite in dev (`sqlite:///./paperreels.db`), Postgres in
production via `DATABASE_URL`. Tables are created at startup (no migration tool for now).

## Environment

| Var | Default (dev) | Purpose |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./paperreels.db` | SQLAlchemy URL (`postgresql+psycopg://…` in prod) |
| `SECRET_KEY` | dev: generated once, saved to `api/.secret_key` (warn) | pepper for hashing codes/tokens (HMAC-SHA256) |
| `ADMIN_TOKEN` | unset = admin routes disabled | header `X-Admin-Token` for `/api/admin/*` |
| `CORS_ORIGINS` | `http://localhost:5173` | comma-separated allowed origins |
| `IMG_CACHE_DIR` | `./.imgcache` | image proxy disk cache |
| `ENV` | – | `production` = refuse to start without `SECRET_KEY` |
| `TRUST_PROXY` | – | `1` = rate-limit by first `X-Forwarded-For` entry |
| `IMG_ALLOWED_HOSTS` | – | extra image proxy hosts |

## Accounts (no email, no passwords)

- **Invite code** (`PR-XXXX-XXXX`, Crockford base32, single use, expires after 30 days): created by the
  admin (CLI `uv run python -m app.admin invite --count 5 [--note "Marco"]` or `POST /api/admin/invites`).
- **Redeem**: invite code + display name → new user, a **personal login code** (`XXXX-XXXX-XXXX-XXXX`,
  80 random bits, shown to the user once and retrievable from an already-signed-in device) and a device token.
- **Login on another device**: personal login code → device token.
- **Device token**: 256-bit random, sent as `Authorization: Bearer <token>`, no expiry, revocable (logout).
- Only HMAC hashes of codes and tokens are stored. Auth routes are rate limited (10/min per IP, in memory).

## Endpoints

| Method | Path | Auth | Body → Response |
|---|---|---|---|
| GET | `/api/health` | – | `{ok: true, version}` |
| POST | `/api/auth/redeem` | – | `{invite_code, username?, password?, name?, device_name?}` → `{token, login_code, user: {id, name, username, is_admin}}` (name defaults to the username; 409 if the username is taken) |
| POST | `/api/auth/password` | – | `{username, password, device_name?}` → `{token, user}`; 401 "Wrong username or password" |
| POST | `/api/auth/login` | – | `{login_code, device_name?}` → `{token, user}` (the login code is the recovery code) |
| POST | `/api/auth/logout` | bearer | → 204 (revokes this token) |
| GET | `/api/me` | bearer | → `{user: {id, name, created_at, is_admin, username, has_password}, login_code, devices: [{id, name, created_at, last_seen_at, current}]}` |
| POST | `/api/me/login-code/rotate` | bearer | → `{login_code}` (old code stops working; tokens stay valid) |
| DELETE | `/api/me/devices/{id}` | bearer | → 204 |
| POST | `/api/me/credentials` | bearer (rate limited) | `{username, password, current_password?}` → `{username, has_password}`; `current_password` required (403 if wrong) once a password exists; 409 username taken |
| POST | `/api/sync` | bearer | see below |
| POST | `/api/admin/invites` | `X-Admin-Token` | `{count: 1..50, note?, expires_days?}` → `{codes: [..]}` |
| GET | `/api/admin/users` | `X-Admin-Token` | → list of users: `{id, name, username, is_admin, has_password, created_at, last_seen_at, devices, device_list, saved, records, invited_by}` |
| DELETE | `/api/admin/users/{id}` | `X-Admin-Token` | → 204 (deletes the user, its devices and synced data) |
| POST | `/api/admin/admins` | `X-Admin-Token` | `{invite_code? | user_id?, admin=true}` → `{id, name, is_admin}` (user picked by the invite they redeemed) |
| POST | `/api/me/invites` | Bearer, admin user | `{count: 1..10, note?, expires_days?}` → `{codes, invites}`; 403 if not admin |
| GET | `/api/me/admin/users` | Bearer, admin user | → `{users: [...same as /api/admin/users, plus me]}` |
| DELETE | `/api/me/admin/users/{id}` | Bearer, admin user | → 204; 400 for your own account |
| GET | `/api/me/invites` | Bearer, admin user | → `{invites: [{id, note, created_at, expires_at, used_at, used_by, status}]}` (codes are never shown again) |
| GET | `/api/img?u=<url-encoded>` | – | proxied image (see below) |
| GET | `/api/toc?doi=<doi>&journal=<id>` | – | `{"url": …}` graphical abstract found live (see below) |

Usernames: 3-30 of `a-z 0-9 . _ -` (stored lower case, not starting with a symbol). Passwords: 8-128 characters,
hashed with scrypt.

Errors: JSON `{detail}` with 400 (bad input, including schema validation; never 422), 401 (bad/missing token or code),
403 (not an admin, wrong current password), 409 (username taken),
404 (unknown invite code, unknown device, or admin routes while `ADMIN_TOKEN` is unset), 410 (invite used/expired),
413 (sync body > 5 MB), 429 (rate limited, `Retry-After: 60`), 502 (image proxy upstream failure).

Note: to show the login code on `/api/me`, store it encrypted (Fernet/AES-GCM with a key derived from
`SECRET_KEY`) in addition to the HMAC used for lookup.

## Sync

One generic record store per user: `(user_id, kind, key) → {data (JSON), updated_at, deleted, seq}`.

| kind | key | data |
|---|---|---|
| `saved` | doi | `{paper, saved_at}` |
| `dismissed` | doi | `{ts}` |
| `seen` | doi | `{ts}` |
| `feed` | feed id | `{name, filters}` |
| `active` | `"active"` | `{feed_id}` |
| `settings` | `"settings"` | `{hide_seen}` |
| `meta` | `"seen_reset_at"` | `{at}` |

`POST /api/sync`

```json
request:  {"cursor": 0, "changes": [{"kind": "saved", "key": "10.1021/jacs.6c01234",
            "data": {"paper": {...}, "saved_at": "..."}, "updated_at": "2026-12-07T15:00:00Z", "deleted": false}]}
response: {"cursor": 1234, "changes": [...same shape...], "has_more": false, "server_time": "..."}
```

- **Push**: each incoming change is applied last-writer-wins on `updated_at` (strictly newer wins; ties keep
  the stored one). `updated_at` more than 5 minutes in the future is clamped to server time. Applied changes get
  a new per-server monotonic `seq`.
- **Pull**: the response returns the user's records with `seq > cursor` (including the ones just pushed, so the
  client can confirm), at most 2000 per call, ordered by seq; `cursor` = last seq returned; `has_more` → call again.
- `meta/seen_reset_at` newer than a `seen` record's `ts` deletes it (server and client side).
- Limits: ≤ 2000 changes per request and `data` ≤ 64 KB per record (both → 400), request body ≤ 5 MB (→ 413).
  `kind` must be one of the table above; `active`/`settings`/`meta` only accept their fixed keys. `updated_at` is any
  ISO 8601 string; the server returns it normalised to UTC with milliseconds (`...T15:00:00.000Z`).
- `meta/seen_reset_at` sweep: `seen` records with `ts` < `data.at` are turned into tombstones (`deleted: true`, new `seq`)
  so other devices receive the deletion.
- Client (web) keeps `{cursor, last_pushed_at}` per account in localStorage, pushes records whose
  `updated_at > last_pushed_at`, syncs on start, on `visibilitychange` → visible, 3 s after local changes,
  and every 5 minutes while visible; works fully offline and catches up later.

## Live graphical abstracts

`GET /api/toc?doi=<doi>&journal=<id>` — for a paper the data has no image for, the card on screen (and the next few)
asks here. The API looks up that one paper: the ACS image CDN for JACS / Org. Lett. / ACS Cent. Sci. / J. Org. Chem. /
ACS Catal. (highest-numbered image of the article; JOC and ACS Catal. file names carry one check character, found by
trying 0-9a-z on the first image; probed with 1-byte range requests on image files only), then the PubMed Central open-access copy
for every publisher (NCBI ID converter, then the article's file list in the AWS Open Data bucket `pmc-oa-opendata`).
Answer `{"url": "<https URL>" | null}`; cached on disk (found 30 days, not found 6 hours; upstream errors are not cached).
The browser hotlinks the URL (proxy fallback as for any image) and runs at most 3 lookups at a time.

Then Cell Press (Chem): Crossref gives the article's PII, the graphical abstract is `ars.els-cdn.com/…/1-s2.0-<PII>-ga1.jpg`.
Then the journal's own Bluesky account (ChemComm, Org. Chem. Front., Angewandte, Chemistry Europe, JACS; public
AppView API, last ~800 posts, indexed for an hour): a post linking the paper carries its graphical abstract.

Springer Nature papers (Nature, Nat. Commun., Nat. Chem., …) need no lookup: the browser builds Figure 1's URL from the
DOI (`…/MediaObjects/41467_2026_79308_Fig1_HTML.png`) and asks the API only when that figure is not online yet.

## Image proxy

`GET /api/img?u=<https URL>` — only for hosts on an allowlist (publisher image CDNs seen in the data:
`acs.silverchair-cdn.com`, `pubs.acs.org`, `onlinelibrary.wiley.com`, `chemistry-europe.onlinelibrary.wiley.com`,
`media.springernature.com`, `media.nature.com`, `www.science.org`, `www.cell.com`, …), https only, redirects followed manually (max 3) with the allowlist re-checked on every hop, response must be `image/*` and ≤ 5 MB, honest User-Agent (no email), no Referer.
Disallowed host / non-https → 400; upstream failure, non-image or too large → 502. `*.onlinelibrary.wiley.com` is allowed;
extra hosts via `IMG_ALLOWED_HOSTS`. User-Agent `PaperReels-img/0.1`.
Disk cache with 3-day TTL and a size cap (e.g. 300 MB, LRU); responses carry `Cache-Control: public, max-age=86400`.
The web app uses it only after the direct (hotlinked, `referrerpolicy=no-referrer`) load fails.
