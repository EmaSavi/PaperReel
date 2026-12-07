"""Image proxy: allowlisted https hosts only, manual redirects, image/* only, size-capped, disk-cached."""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response

router = APIRouter(prefix="/api")

MAX_BYTES = 5 * 1024 * 1024
MAX_REDIRECTS = 3
USER_AGENT = "PaperReels-img/0.1"
_lock = threading.Lock()


def host_allowed(host: str, allowed: tuple[str, ...]) -> bool:
    host = host.lower().rstrip(".")
    for a in allowed:
        a = a.lower()
        if a.startswith("*."):
            if host.endswith(a[1:]) and len(host) > len(a) - 1:
                return True
        elif host == a:
            return True
    return False


def check_url(url: str, allowed: tuple[str, ...]) -> str:
    try:
        p = urlsplit(url)
        host, port = p.hostname, p.port
    except ValueError:
        raise HTTPException(400, "Invalid URL") from None
    if p.scheme != "https":
        raise HTTPException(400, "Only https URLs are allowed")
    if not host or p.username or p.password or port not in (None, 443):
        raise HTTPException(400, "URL not allowed")
    if not host_allowed(host, allowed):
        raise HTTPException(400, "Host not allowed")
    return url


class Cache:
    def __init__(self, directory: str, ttl: int, max_bytes: int):
        self.dir, self.ttl, self.max_bytes = Path(directory), ttl, max_bytes

    def _paths(self, url: str) -> tuple[Path, Path]:
        k = hashlib.sha256(url.encode()).hexdigest()
        return self.dir / f"{k}.bin", self.dir / f"{k}.json"

    def get(self, url: str) -> tuple[bytes, str] | None:
        data_p, meta_p = self._paths(url)
        try:
            meta = json.loads(meta_p.read_text(encoding="utf-8"))
            if time.time() - meta["fetched_at"] > self.ttl:
                return None
            body = data_p.read_bytes()
            now = time.time()
            os.utime(data_p, (now, now))  # LRU: mtime = last use
            return body, meta["content_type"]
        except (OSError, ValueError, KeyError):
            return None

    def put(self, url: str, body: bytes, content_type: str) -> None:
        data_p, meta_p = self._paths(url)
        try:
            with _lock:
                self.dir.mkdir(parents=True, exist_ok=True)
                tmp = data_p.with_suffix(".tmp")
                tmp.write_bytes(body)
                os.replace(tmp, data_p)
                meta_p.write_text(json.dumps({"content_type": content_type, "fetched_at": time.time()}), encoding="utf-8")
                self._evict()
        except OSError:
            pass  # cache is best-effort

    def _evict(self) -> None:
        files = [(p.stat().st_mtime, p.stat().st_size, p) for p in self.dir.glob("*.bin")]
        total = sum(s for _, s, _ in files)
        for _, size, p in sorted(files):
            if total <= self.max_bytes:
                break
            p.unlink(missing_ok=True)
            p.with_suffix(".json").unlink(missing_ok=True)
            total -= size


def _fetch(client: httpx.Client, url: str, allowed: tuple[str, ...]) -> tuple[bytes, str]:
    for _ in range(MAX_REDIRECTS + 1):
        check_url(url, allowed)
        try:
            with client.stream("GET", url, headers={"User-Agent": USER_AGENT, "Accept": "image/*"}) as r:
                if r.status_code in (301, 302, 303, 307, 308):
                    loc = r.headers.get("location")
                    if not loc:
                        raise HTTPException(502, "Bad redirect from upstream")
                    url = urljoin(url, loc)  # re-checked at top of loop
                    continue
                if r.status_code != 200:
                    raise HTTPException(502, f"Upstream returned {r.status_code}")
                ctype = r.headers.get("content-type", "").split(";")[0].strip().lower()
                if not ctype.startswith("image/"):
                    raise HTTPException(502, "Upstream response is not an image")
                declared = r.headers.get("content-length", "")
                if declared.isdigit() and int(declared) > MAX_BYTES:
                    raise HTTPException(502, "Upstream image too large")
                buf = bytearray()
                for chunk in r.iter_bytes():
                    buf += chunk
                    if len(buf) > MAX_BYTES:
                        raise HTTPException(502, "Upstream image too large")
                return bytes(buf), ctype
        except httpx.HTTPError:
            raise HTTPException(502, "Upstream request failed") from None
    raise HTTPException(502, "Too many redirects")


@router.get("/img")
def img(request: Request, u: str = Query(..., max_length=4096)):
    st = request.app.state
    allowed = st.settings.img_hosts
    url = check_url(u, allowed)
    cache: Cache = st.img_cache
    hit = cache.get(url)
    if hit is None:
        with st.http_factory() as client:
            body, ctype = _fetch(client, url, allowed)
        cache.put(url, body, ctype)
    else:
        body, ctype = hit
    return Response(
        body,
        media_type=ctype,
        headers={
            "Cache-Control": "public, max-age=86400",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )
