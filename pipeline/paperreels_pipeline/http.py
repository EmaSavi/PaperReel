"""Shared HTTP client: disk cache, per-host rate limiting, retries, manual redirects.

Secrets (CONTACT_EMAIL -> `mailto=`, OPENALEX_API_KEY -> `api_key=`) are added to the
outgoing request only; they are never part of the cache key, the cache files, the
returned `Response.url`, or error messages.
"""
from __future__ import annotations

import email.utils
import hashlib
import json
import os
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse

import httpx

from .config import PIPELINE_ROOT

DEFAULT_CACHE_DIR = PIPELINE_ROOT / ".cache"
DEFAULT_TTL = 24 * 3600
DEFAULT_MAX_BYTES = 8 * 1024 * 1024

HOST_INTERVALS = {"api.openalex.org": 0.15, "api.crossref.org": 0.5, "www.ncbi.nlm.nih.gov": 0.4,
                  "pmc-oa-opendata.s3.amazonaws.com": 0.2,
                  "acs.silverchair-cdn.com": 0.25}
DEFAULT_INTERVAL = 2.0

SECRET_PARAMS = {"mailto", "api_key"}
RELEVANT_HEADERS = ("accept", "referer", "accept-language")
REDIRECT_CODES = {301, 302, 303, 307, 308}


def redact_url(url: str) -> str:
    """Remove secret query params (mailto, api_key) from a URL."""
    p = urlparse(url)
    if not p.query:
        return url
    kept = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if k.lower() not in SECRET_PARAMS]
    return urlunparse(p._replace(query=urlencode(kept, safe=":,|/")))


def cache_key(method: str, url: str, headers: dict | None = None, max_bytes: int | None = None) -> str:
    """Stable key from method + redacted URL + relevant request headers (+ read limit)."""
    h = {k.lower(): v for k, v in (headers or {}).items()}
    rel = {k: h[k] for k in RELEVANT_HEADERS if k in h}
    blob = json.dumps([method.upper(), redact_url(url), sorted(rel.items()), max_bytes or 0])
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:40]


@dataclass
class Response:
    status: int  # 0 = transport failure (see `error`)
    headers: dict = field(default_factory=dict)  # lower-cased names
    body: bytes = b""
    url: str = ""  # final URL, redacted
    requested_url: str = ""  # redacted
    from_cache: bool = False
    truncated: bool = False
    error: str | None = None
    redirects: list = field(default_factory=list)  # redacted hop URLs

    @property
    def ok(self) -> bool:
        return 200 <= self.status < 300 and self.error is None

    @property
    def text(self) -> str:
        ctype = self.headers.get("content-type", "")
        enc = "utf-8"
        if "charset=" in ctype.lower():
            enc = ctype.lower().split("charset=")[1].split(";")[0].strip().strip('"') or "utf-8"
        try:
            return self.body.decode(enc, errors="replace")
        except LookupError:
            return self.body.decode("utf-8", errors="replace")

    def json(self):
        return json.loads(self.body.decode("utf-8", errors="replace"))


class HttpClient:
    def __init__(
        self,
        cache_dir: Path | str | None = None,
        ttl: float = DEFAULT_TTL,
        contact_email: str | None = None,
        openalex_api_key: str | None = None,
        max_retries: int = 3,
        max_redirects: int = 8,
        timeout: float = 25.0,
        transport: httpx.BaseTransport | None = None,
        sleep=time.sleep,
        clock=time.monotonic,
        use_cache: bool = True,
    ):
        self.cache_dir = Path(cache_dir) if cache_dir else DEFAULT_CACHE_DIR
        self.ttl = ttl
        self.email = contact_email if contact_email is not None else (os.environ.get("CONTACT_EMAIL") or None)
        self.api_key = openalex_api_key if openalex_api_key is not None else (os.environ.get("OPENALEX_API_KEY") or None)
        self.max_retries = max_retries
        self.max_redirects = max_redirects
        self.use_cache = use_cache
        self._sleep = sleep
        self._clock = clock
        ua = "PaperReels/0.1"
        if self.email:
            ua += f" (+mailto:{self.email})"
        self.user_agent = ua
        self._http = httpx.Client(
            timeout=httpx.Timeout(timeout, connect=10.0), follow_redirects=False, transport=transport
        )
        self._locks: dict[str, threading.Lock] = {}
        self._last: dict[str, float] = {}
        self._meta_lock = threading.Lock()
        self._warned = False

    # ---- public -----------------------------------------------------------------
    def get(self, url, *, headers=None, max_bytes=DEFAULT_MAX_BYTES, use_cache=None, ttl=None) -> Response:
        """GET with cache/rate-limit/retries. Never raises: failures come back as status 0 + error."""
        headers = dict(headers or {})
        use_cache = self.use_cache if use_cache is None else use_cache
        key = cache_key("GET", url, headers, max_bytes)
        if use_cache:
            cached = self._cache_read(key, self.ttl if ttl is None else ttl)
            if cached:
                return cached
        try:
            resp = self._fetch(url, headers, max_bytes)
        except Exception as e:  # defensive: never stop a run
            resp = Response(0, url=redact_url(url), requested_url=redact_url(url), error=self._scrub(f"{type(e).__name__}: {e}"))
        if use_cache and self._cacheable(resp):
            self._cache_write(key, resp)
        return resp

    def close(self):
        self._http.close()

    # ---- internals --------------------------------------------------------------
    @staticmethod
    def _cacheable(r: Response) -> bool:
        return r.error is None and r.status != 0 and r.status != 429 and r.status < 500

    def _scrub(self, text: str) -> str:
        for secret in (self.email, self.api_key):
            if secret:
                text = text.replace(secret, "REDACTED")
        return text

    def _decorate(self, url: str) -> str:
        """Add mailto / api_key for OpenAlex and Crossref only."""
        host = (urlparse(url).hostname or "").lower()
        extra = []
        if host in ("api.openalex.org", "api.crossref.org") and self.email:
            extra.append(("mailto", self.email))
        if host == "api.openalex.org" and self.api_key:
            extra.append(("api_key", self.api_key))
        if not extra:
            return url
        p = urlparse(url)
        existing = {k.lower() for k, _ in parse_qsl(p.query)}
        extra = [(k, v) for k, v in extra if k not in existing]
        q = (p.query + "&" if p.query else "") + urlencode(extra)
        return urlunparse(p._replace(query=q))

    def _host_lock(self, host: str) -> threading.Lock:
        with self._meta_lock:
            return self._locks.setdefault(host, threading.Lock())

    def _fetch(self, url: str, headers: dict, max_bytes: int) -> Response:
        current = url
        hops: list[str] = []
        for _ in range(self.max_redirects + 1):
            host = (urlparse(current).hostname or "").lower()
            status, rh, body, truncated, err = self._request_with_retries(host, current, headers, max_bytes)
            if err is None and status in REDIRECT_CODES and rh.get("location"):
                current = urljoin(current, rh["location"])
                hops.append(redact_url(current))
                continue
            return Response(
                status, rh, body, url=redact_url(current), requested_url=redact_url(url),
                truncated=truncated, error=err, redirects=hops,
            )
        return Response(0, url=redact_url(current), requested_url=redact_url(url), error="too many redirects", redirects=hops)

    def _request_with_retries(self, host, url, headers, max_bytes):
        interval = HOST_INTERVALS.get(host, DEFAULT_INTERVAL)
        # The contact email goes only to the scholarly APIs, never to publisher sites.
        ua = self.user_agent if host in ("api.openalex.org", "api.crossref.org") else "PaperReels/0.1"
        send_headers = {"User-Agent": ua, "Accept": "*/*"}
        send_headers.update(headers)
        real_url = self._decorate(url)
        with self._host_lock(host):  # one in-flight request per host
            status, rh, body, truncated, err = 0, {}, b"", False, None
            for attempt in range(self.max_retries + 1):
                wait = interval - (self._clock() - self._last.get(host, -1e9))
                if wait > 0:
                    self._sleep(wait)
                delay = min(2.0 ** attempt, 30.0)
                try:
                    status, rh, body, truncated = self._once(real_url, send_headers, max_bytes)
                    err = None
                except httpx.HTTPError as e:
                    status, rh, body, truncated = 0, {}, b"", False
                    err = self._scrub(f"{type(e).__name__}: {e}")
                finally:
                    self._last[host] = self._clock()
                if err is None and status != 429 and status < 500:
                    break
                if attempt < self.max_retries:
                    ra = self._retry_after(rh)
                    self._sleep(min(ra if ra is not None else delay, 60.0))
            return status, rh, body, truncated, err

    def _once(self, url, headers, max_bytes):
        body = bytearray()
        truncated = False
        with self._http.stream("GET", url, headers=headers) as r:
            for chunk in r.iter_bytes():
                body += chunk
                if len(body) >= max_bytes:
                    truncated = True
                    break
            rh = {k.lower(): v for k, v in r.headers.items()}
            status = r.status_code
        return status, rh, bytes(body[:max_bytes]), truncated

    @staticmethod
    def _retry_after(rh: dict) -> float | None:
        v = rh.get("retry-after")
        if not v:
            return None
        try:
            return max(0.0, float(v))
        except ValueError:
            try:
                dt = email.utils.parsedate_to_datetime(v)
                return max(0.0, dt.timestamp() - time.time())
            except (TypeError, ValueError):
                return None

    # ---- cache ------------------------------------------------------------------
    def _paths(self, key: str):
        base = self.cache_dir.resolve()
        if os.name == "nt" and not str(base).startswith("\\\\?\\"):
            base = Path("\\\\?\\" + str(base))  # bypass MAX_PATH (deep project paths on Windows)
        d = base / key[:2]
        return d / f"{key}.json", d / f"{key}.body"

    def _cache_read(self, key: str, ttl: float) -> Response | None:
        meta_p, body_p = self._paths(key)
        try:
            meta = json.loads(meta_p.read_text(encoding="utf-8"))
            if time.time() - meta["stored_at"] > ttl:
                return None
            body = body_p.read_bytes()
        except (OSError, ValueError, KeyError):
            return None
        return Response(
            meta["status"], meta["headers"], body, url=meta["url"], requested_url=meta["requested_url"],
            from_cache=True, truncated=meta.get("truncated", False), redirects=meta.get("redirects", []),
        )

    def _cache_write(self, key: str, r: Response) -> None:
        meta_p, body_p = self._paths(key)
        try:
            meta_p.parent.mkdir(parents=True, exist_ok=True)
            tmp = body_p.with_suffix(".body.tmp")
            tmp.write_bytes(r.body)
            os.replace(tmp, body_p)
            meta = {
                "stored_at": time.time(), "status": r.status, "headers": r.headers, "url": r.url,
                "requested_url": r.requested_url, "truncated": r.truncated, "redirects": r.redirects,
            }
            tmp2 = meta_p.with_suffix(".json.tmp")
            tmp2.write_text(json.dumps(meta), encoding="utf-8")
            os.replace(tmp2, meta_p)
        except OSError as e:
            if not self._warned:
                self._warned = True
                print(f"[http] cache write failed ({type(e).__name__}): caching disabled for failures", flush=True)
