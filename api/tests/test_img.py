import httpx

from tests.conftest import mock_transport

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 100
OK = "https://media.springernature.com/m685/x/Fig1.png"


def handler_factory(calls, **kw):
    def handler(request: httpx.Request):
        calls.append(request)
        if kw.get("fn"):
            return kw["fn"](request)
        return httpx.Response(200, content=PNG, headers={"content-type": "image/png"})

    return handler


def get(client, url):
    return client.get("/api/img", params={"u": url})


def test_ok_headers_and_request_hygiene(make_client):
    calls = []
    c = make_client(mock_transport(handler_factory(calls)))
    r = get(c, OK)
    assert r.status_code == 200 and r.content == PNG and r.headers["content-type"] == "image/png"
    assert r.headers["cache-control"] == "public, max-age=86400"
    req = calls[0]
    assert req.headers["user-agent"] == "PaperReels-img/0.1" and "referer" not in req.headers
    assert "@" not in req.headers["user-agent"]


def test_allowlist_and_scheme(make_client):
    calls = []
    c = make_client(mock_transport(handler_factory(calls)))
    assert get(c, "https://evil.example.com/a.png").status_code == 400
    assert get(c, "http://media.springernature.com/a.png").status_code == 400
    assert get(c, "https://media.springernature.com.evil.com/a.png").status_code == 400
    assert get(c, "https://user:pw@media.springernature.com/a.png").status_code == 400
    assert get(c, "https://media.springernature.com:8443/a.png").status_code == 400
    assert get(c, "file:///etc/passwd").status_code == 400
    assert get(c, "https://advanced.onlinelibrary.wiley.com/cms/a.png").status_code == 200
    assert len(calls) == 1


def test_redirect_to_disallowed_host(make_client):
    def fn(req):
        return httpx.Response(302, headers={"location": "https://evil.example.com/x.png"})

    c = make_client(mock_transport(handler_factory([], fn=fn)))
    assert get(c, OK).status_code == 400


def test_redirect_to_http_rejected(make_client):
    c = make_client(mock_transport(handler_factory([], fn=lambda r: httpx.Response(302, headers={"location": "http://media.nature.com/x"}))))
    assert get(c, OK).status_code == 400


def test_redirect_to_allowed_host_followed(make_client):
    def fn(req):
        if req.url.host == "media.springernature.com":
            return httpx.Response(301, headers={"location": "https://media.nature.com/other.png"})
        return httpx.Response(200, content=PNG, headers={"content-type": "image/png"})

    c = make_client(mock_transport(handler_factory([], fn=fn)))
    assert get(c, OK).status_code == 200


def test_redirect_loop(make_client):
    c = make_client(mock_transport(handler_factory([], fn=lambda r: httpx.Response(302, headers={"location": OK}))))
    assert get(c, OK).status_code == 502


def test_non_image(make_client):
    c = make_client(mock_transport(handler_factory([], fn=lambda r: httpx.Response(200, content=b"<html>", headers={"content-type": "text/html"}))))
    assert get(c, OK).status_code == 502


def test_upstream_error_status_and_network(make_client):
    c = make_client(mock_transport(handler_factory([], fn=lambda r: httpx.Response(404))))
    assert get(c, OK).status_code == 502

    def boom(req):
        raise httpx.ConnectError("down")

    c2 = make_client(mock_transport(handler_factory([], fn=boom)))
    assert get(c2, OK).status_code == 502


def test_oversize_body_and_declared(make_client):
    big = b"x" * (5 * 1024 * 1024 + 1)
    c = make_client(mock_transport(handler_factory([], fn=lambda r: httpx.Response(200, content=big, headers={"content-type": "image/jpeg"}))))
    assert get(c, OK).status_code == 502
    c2 = make_client(mock_transport(handler_factory([], fn=lambda r: httpx.Response(200, content=b"x", headers={"content-type": "image/jpeg", "content-length": str(10**7)}))))
    assert get(c2, OK + "?2").status_code == 502


def test_cache_hit_calls_upstream_once(make_client):
    calls = []
    c = make_client(mock_transport(handler_factory(calls)))
    assert get(c, OK).status_code == 200
    r = get(c, OK)
    assert r.status_code == 200 and r.content == PNG and r.headers["content-type"] == "image/png"
    assert len(calls) == 1


def test_cache_ttl_expiry(make_client, settings):
    calls = []
    c = make_client(mock_transport(handler_factory(calls)), img_cache_ttl=-1)
    get(c, OK)
    get(c, OK)
    assert len(calls) == 2


def test_cache_lru_eviction(make_client, settings):
    calls = []
    c = make_client(mock_transport(handler_factory(calls)), img_cache_max_bytes=len(PNG) * 2 + 10)
    import os, time
    from pathlib import Path

    for i in range(3):
        get(c, OK + f"?{i}")
        time.sleep(0.02)
    files = list(Path(settings.img_cache_dir).glob("*.bin"))
    assert len(files) == 2
    get(c, OK + "?0")  # evicted oldest -> refetch
    assert len(calls) == 4
