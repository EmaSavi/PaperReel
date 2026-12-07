"""Hotlink test for an image URL: with and without a Referer."""
from __future__ import annotations

from dataclasses import asdict, dataclass

from .http import HttpClient

REFERER = "https://paperreels.github.io/"
READ_LIMIT = 64 * 1024


def looks_like_image(body: bytes) -> bool:
    b = body[:512]
    if b.startswith((b"\x89PNG", b"\xff\xd8\xff", b"GIF87a", b"GIF89a")):
        return True
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return True
    if b[4:8] == b"ftyp" and b[8:12] in (b"avif", b"avis", b"heic", b"mif1"):
        return True
    low = b.lstrip().lower()
    if low.startswith(b"<svg") or (low.startswith(b"<?xml") and b"<svg" in low):
        return True
    return False


@dataclass
class FetchResult:
    status: int = 0
    content_type: str | None = None
    bytes: int = 0
    is_image: bool = False
    error: str | None = None

    @property
    def works(self) -> bool:
        return self.status == 200 and self.is_image


@dataclass
class ImageCheck:
    url: str
    no_referer: FetchResult
    with_referer: FetchResult

    @property
    def verdict(self) -> str:
        return hotlink_verdict(self.no_referer.works, self.with_referer.works)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["verdict"] = self.verdict
        return d


def hotlink_verdict(no_referer_ok: bool, referer_ok: bool) -> str:
    if no_referer_ok:
        return "ok"
    if referer_ok:
        return "ok-any"
    return "needs proxy"


def _fetch(client: HttpClient, url: str, referer: str | None) -> FetchResult:
    headers = {"Accept": "image/avif,image/webp,image/*,*/*;q=0.8"}
    if referer:
        headers["Referer"] = referer
    r = client.get(url, headers=headers, max_bytes=READ_LIMIT)
    if r.status == 0:
        return FetchResult(error=r.error)
    ct = r.headers.get("content-type")
    return FetchResult(
        status=r.status, content_type=ct,
        bytes=int(r.headers.get("content-length") or 0) if r.truncated and r.headers.get("content-length", "").isdigit() else len(r.body),
        is_image=looks_like_image(r.body) or (bool(ct) and ct.lower().startswith("image/") and len(r.body) > 0),
    )


def check_image(client: HttpClient, url: str) -> ImageCheck:
    return ImageCheck(url, _fetch(client, url, None), _fetch(client, url, REFERER))
