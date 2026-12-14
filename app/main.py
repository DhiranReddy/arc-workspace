import asyncio
import base64
import hashlib
import html
import json
import logging
import mimetypes
import re
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import live, ratelimit
from .audit_context import AuditContext
from .config import FRONTEND, settings
from .deployment import ensure_production_ready
from .live import AnnounceChanges
from .observability import start_error_reports, start_logging
from .routers.access import router as access_router
from .routers.account import router as account_router
from .routers.activity import router as activity_router
from .routers.assistant import router as assistant_router
from .routers.attachments import router as attachments_router
from .routers.auth import router as auth_router
from .routers.business import router as business_router
from .routers.calendar import router as calendar_router
from .routers.calendar_connect import router as calendar_connect_router
from .routers.company import router as company_router
from .routers.connect import router as connect_router
from .routers.epics import router as epics_router
from .routers.integrations import router as integrations_router
from .routers.memory import router as memory_router
from .routers.oauth import router as oauth_router
from .routers.one_on_ones import router as one_on_ones_router
from .routers.organization import router as organization_router
from .routers.people import router as people_router
from .routers.projects import router as projects_router
from .routers.slack_standup import router as slack_standup_router
from .routers.splits import router as splits_router
from .routers.sprints import router as sprints_router
from .routers.time_off import router as time_off_router
from .routers.timers import router as timers_router
from .routers.triage import router as triage_router
from .routers.workspace import router as workspace_router
from .security_headers import ProductionHosts, RequestBodyLimits, SecurityHeaders
from .store import MongoStore, store
from .version import __version__

start_logging()
start_error_reports()
ensure_production_ready(settings)

logger = logging.getLogger(__name__)


async def _every_minute() -> None:
    from .notify import run_due

    while True:
        tick = asyncio.create_task(asyncio.to_thread(run_due, datetime.now(UTC)))
        try:
            # Shield the worker from task cancellation. If shutdown lands during
            # a send, wait for the bounded provider call to finish so the
            # outbox can record its result before the process exits.
            await asyncio.shield(tick)
        except asyncio.CancelledError:
            try:
                await asyncio.shield(tick)
            except Exception:
                logger.exception("Scheduled messages failed during shutdown")
            raise
        except Exception:
            # A failed tick must not stop tomorrow's standup.
            logger.exception("Scheduled messages failed this minute")
        await asyncio.sleep(60)


@asynccontextmanager
async def lifespan(_: FastAPI):
    # With MongoDB there may be several workers or servers: changes go through it.
    relay_stop = None
    if isinstance(store, MongoStore) and not hasattr(store, "postgres"):
        relay_stop = live.relay_through(store.database)
    ticker = asyncio.create_task(_every_minute()) if settings.scheduler_enabled else None
    try:
        yield
    finally:
        if ticker:
            ticker.cancel()
            try:
                await ticker
            except asyncio.CancelledError:
                pass
            except Exception:
                logger.exception("Scheduled-message task failed during shutdown")
        try:
            if relay_stop:
                stopped = await asyncio.to_thread(live.stop_relay, relay_stop)
                if not stopped:
                    logger.error("Live database relay did not stop within its shutdown deadline")
        finally:
            client = getattr(store, "client", None)
            if client is not None:
                await asyncio.to_thread(client.close)


# Browsers want a manifest served as one; Python's table does not know the
# extension and would call it text/plain.
mimetypes.add_type("application/manifest+json", ".webmanifest")

app = FastAPI(title=settings.app_name, version=__version__, lifespan=lifespan, docs_url=None)


# Swagger UI loads from a CDN and starts with an inline script, both of which
# the site-wide policy blocks. This page alone allows that CDN and that one
# script, by hash; SecurityHeaders keeps a policy a response already sets.
_docs_page = get_swagger_ui_html(openapi_url=app.openapi_url, title=f"{app.title} API")
_docs_script = re.search(rb"<script>(.*?)</script>", _docs_page.body, re.S).group(1)
DOCS_CONTENT_SECURITY_POLICY = (
    "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; "
    "script-src 'self' https://cdn.jsdelivr.net "
    f"'sha256-{base64.b64encode(hashlib.sha256(_docs_script).digest()).decode()}'; "
    "style-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'; "
    "img-src 'self' data: https://fastapi.tiangolo.com; connect-src 'self'"
)


@app.get("/docs", include_in_schema=False)
def api_docs() -> HTMLResponse:
    return HTMLResponse(
        _docs_page.body,
        headers={"content-security-policy": DOCS_CONTENT_SECURITY_POLICY},
    )


app.include_router(business_router)
app.include_router(company_router)


class Revalidated(StaticFiles):
    """The page's files, which a browser must check are current before reusing.

    Without saying so, a browser guesses how long a file stays fresh from its
    age -- days, for a stylesheet a week old -- and a new design stayed
    invisible until someone forced a reload. "no-cache" still caches: an
    unchanged file costs a 304 and no body.
    """

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


app.mount("/static", Revalidated(directory=FRONTEND), name="static")
# Pages watching a project hear when it changes, and re-read it.
app.add_middleware(AnnounceChanges)
app.add_middleware(ProductionHosts, settings=settings)
app.add_middleware(RequestBodyLimits)
# Starlette places later middleware outside earlier ones. Security policy and
# request attribution therefore wrap host/body rejections as well as routes.
app.add_middleware(SecurityHeaders)
app.add_middleware(AuditContext)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Operation-ID"],
    expose_headers=["Retry-After", "X-Request-ID", "X-Total-Count", "X-Unread-Count"],
    max_age=600,
)
app.include_router(auth_router)
app.include_router(oauth_router)
app.include_router(account_router)
app.include_router(activity_router)
app.include_router(access_router)
app.include_router(projects_router)
app.include_router(sprints_router)
app.include_router(splits_router)
app.include_router(epics_router)
app.include_router(attachments_router)
app.include_router(timers_router)
app.include_router(one_on_ones_router)
app.include_router(people_router)
app.include_router(organization_router)
app.include_router(time_off_router)
app.include_router(workspace_router)
app.include_router(calendar_router)
app.include_router(calendar_connect_router)
app.include_router(triage_router)
app.include_router(slack_standup_router)
app.include_router(memory_router)
app.include_router(integrations_router)
app.include_router(connect_router)
app.include_router(assistant_router)


@app.get("/", include_in_schema=False)
def frontend(request: Request):
    return _public_page(request, "landing.html", "/")


@app.get("/login", include_in_schema=False)
@app.get("/app", include_in_schema=False)
def product_entry():
    return FileResponse(FRONTEND / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/download", include_in_schema=False)
def desktop_download_page(request: Request):
    return _public_page(request, "downloads.html", "/download")


@app.get("/privacy", include_in_schema=False)
def privacy_page(request: Request):
    return _public_page(request, "privacy.html", "/privacy")


@app.get("/terms", include_in_schema=False)
def terms_page(request: Request):
    return _public_page(request, "terms.html", "/terms")


def _public_page(request: Request, filename: str, path: str) -> HTMLResponse:
    """Render public metadata against the configured canonical public origin."""
    origin = (settings.frontend_url or settings.public_url or str(request.base_url)).rstrip("/")
    safe_origin = html.escape(origin, quote=True)
    content = (FRONTEND / filename).read_text(encoding="utf-8")
    content = content.replace("{{PUBLIC_ORIGIN}}", safe_origin)
    content = content.replace("{{CANONICAL_URL}}", html.escape(f"{origin}{path}", quote=True))
    return HTMLResponse(content, headers={"Cache-Control": "no-cache"})


@app.get("/robots.txt", include_in_schema=False)
def robots(request: Request) -> Response:
    origin = (settings.frontend_url or settings.public_url or str(request.base_url)).rstrip("/")
    body = (
        "User-agent: *\n"
        "Disallow: /api/\n"
        "Disallow: /auth/\n"
        "Disallow: /projects/\n"
        "Disallow: /organizations/\n"
        "Disallow: /workspaces/\n"
        "Disallow: /calendar/\n"
        "Disallow: /stories/\n"
        "Disallow: /docs\n"
        "Disallow: /openapi.json\n"
        f"Sitemap: {origin}/sitemap.xml\n"
    )
    return Response(body, media_type="text/plain", headers={"Cache-Control": "no-cache"})


@app.get("/sitemap.xml", include_in_schema=False)
def sitemap(request: Request) -> Response:
    origin = html.escape(
        (settings.frontend_url or settings.public_url or str(request.base_url)).rstrip("/")
    )
    body = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        f"<url><loc>{origin}/</loc></url><url><loc>{origin}/download</loc></url>"
        f"<url><loc>{origin}/privacy</loc></url><url><loc>{origin}/terms</loc></url>"
        "</urlset>"
    )
    return Response(body, media_type="application/xml", headers={"Cache-Control": "no-cache"})


@app.get("/downloads/macos", include_in_schema=False)
def download_macos():
    if not settings.desktop_enabled or not settings.desktop_macos_url:
        raise HTTPException(status_code=503, detail="The macOS installer is not published yet")
    return RedirectResponse(settings.desktop_macos_url, status_code=307)


@app.get("/downloads/windows", include_in_schema=False)
def download_windows():
    if not settings.desktop_enabled or not settings.desktop_windows_url:
        raise HTTPException(status_code=503, detail="The Windows installer is not published yet")
    return RedirectResponse(settings.desktop_windows_url, status_code=307)


@app.get("/downloads/availability", include_in_schema=False)
def download_availability():
    return {
        "macos": bool(settings.desktop_enabled and settings.desktop_macos_url),
        "windows": bool(settings.desktop_enabled and settings.desktop_windows_url),
    }


@app.get("/reset-password", include_in_schema=False)
@app.get("/verify-email", include_in_schema=False)
@app.get("/stories/{issue_id}", include_in_schema=False)
@app.get("/slack-link", include_in_schema=False)
def emailed_link():
    # Where the links in emails land. The page reads the token from the query
    # and does the rest; these paths used to answer 404, so a forgotten
    # password could not be reset from the product at all.
    return FileResponse(FRONTEND / "index.html", headers={"Cache-Control": "no-cache"})


@app.post("/client-errors", status_code=204)
async def client_error(request: Request) -> None:
    """An error in someone's browser, logged here -- and so sent on to Sentry
    when that is set up -- because otherwise nobody hears of it. No sign-in: the
    error may be that signing in broke. Limited per address, and trimmed."""
    ratelimit.check(ratelimit.client_key(request, "client-errors"), limit=20, window_seconds=600)
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 4096:
            raise HTTPException(413, "Browser error reports can be up to 4 KB")
        body.extend(chunk)
    try:
        report = json.loads(body.decode("utf-8", "replace"))
    except (ValueError, UnicodeError):
        report = {}
    if not isinstance(report, dict):
        report = {}
    kind = re.sub(r"[^A-Za-z0-9_.:-]", "_", str(report.get("kind", "unknown")))[:80]
    route = str(report.get("route", "/")).split("?", 1)[0].split("#", 1)[0]
    route = route if route.startswith("/") and not route.startswith("//") else "/"
    # Long path segments are identifiers or tokens, not useful operational
    # dimensions. Keep the route shape without retaining those values.
    route = "/".join(":id" if len(part) > 24 else part for part in route[:300].split("/"))
    logger.error("Browser error category=%s route=%s", kind or "unknown", route)


# HEAD too: uptime monitors such as UptimeRobot check with it, and a 405 reads as down.
@app.api_route("/health", methods=["GET", "HEAD"])
def health(response: Response) -> dict[str, str]:
    """What an uptime check or a load balancer asks. It asks the database too:
    a server that cannot reach its data is not up, whatever its process says."""
    status = "ok"
    if hasattr(store, "postgres"):
        try:
            store.ping()
        except Exception:
            status = "database unreachable"
            response.status_code = 503
    elif isinstance(store, MongoStore):
        try:
            store.client.admin.command("ping")
        except Exception:
            status = "database unreachable"
            response.status_code = 503
    response.headers["Cache-Control"] = "no-store"
    if settings.environment == "production":
        return {"status": status}
    # Reports the store that was actually built, not the one that was configured.
    return {
        "status": status,
        "database": "postgresql"
        if hasattr(store, "postgres")
        else "mongodb"
        if isinstance(store, MongoStore)
        else "memory",
        "version": settings.app_version,
    }


@app.get("/health/live")
def liveness(response: Response) -> dict[str, str]:
    """Process-only probe: readiness above may fail while this worker can recover."""
    response.headers["Cache-Control"] = "no-store"
    if settings.environment == "production":
        return {"status": "ok"}
    return {"status": "ok", "version": settings.app_version}
