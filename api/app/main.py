from __future__ import annotations

import logging

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .config import VERSION, Settings
from .db import init_db, make_engine, make_sessionmaker
from .routes import admin, auth, img, me, sync, toc
from .routes.img import USER_AGENT, Cache
from .security import RateLimiter


def create_app(settings: Settings | None = None, transport: httpx.BaseTransport | None = None) -> FastAPI:
    """`transport` lets tests replace the network used by the image proxy."""
    settings = settings or Settings.from_env()
    app = FastAPI(title="PaperReels API", version=VERSION, docs_url="/api/docs", openapi_url="/api/openapi.json")
    engine = make_engine(settings.database_url)
    init_db(engine)
    app.state.settings = settings
    app.state.engine = engine
    app.state.sessionmaker = make_sessionmaker(engine)
    app.state.limiter = RateLimiter(settings.auth_rate_limit, settings.auth_rate_window)
    app.state.img_cache = Cache(settings.img_cache_dir, settings.img_cache_ttl, settings.img_cache_max_bytes)
    app.state.http_factory = lambda: httpx.Client(
        transport=transport, follow_redirects=False, timeout=httpx.Timeout(10.0), headers={"User-Agent": USER_AGENT}
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Admin-Token"],
        max_age=600,
    )

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError):
        msg = "; ".join(f"{'.'.join(str(p) for p in e['loc'][1:])}: {e['msg']}" for e in exc.errors()[:3])
        return JSONResponse({"detail": msg or "Invalid request"}, status_code=400)

    @app.get("/api/health")
    def health():
        return {"ok": True, "version": VERSION}

    for r in (auth.router, me.router, sync.router, admin.router, img.router, toc.router):
        app.include_router(r)
    return app


_app: FastAPI | None = None


def __getattr__(name: str):
    """Lazy `app` for `uvicorn app.main:app`, so importing create_app (tests, CLI) has no side effects."""
    global _app
    if name == "app":
        if _app is None:
            logging.basicConfig(level=logging.INFO)
            _app = create_app()
        return _app
    raise AttributeError(name)
