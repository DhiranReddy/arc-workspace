import asyncio
import json
import logging
import mimetypes
import re
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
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

start_logging()
start_error_reports()
ensure_production_ready(settings)

logger = logging.getLogger(__name__)


async def _every_minute() -> None:
    from .notify import run_due

    while True:
        try:
            await asyncio.to_thread(run_due, datetime.now(UTC))
        except Exception:
            # A failed tick must not stop tomorrow's standup.
            logger.exception("Scheduled messages failed this minute")
        await asyncio.sleep(60)


@asynccontextmanager
async def lifespan(_: FastAPI):
    # With MongoDB there may be several workers or servers: changes go through it.
    if isinstance(store, MongoStore) and not hasattr(store, "postgres"):
        live.relay_through(store.database)
    ticker = asyncio.create_task(_every_minute()) if settings.scheduler_enabled else None
    yield
    if ticker:
        ticker.cancel()


# Browsers want a manifest served as one; Python's table does not know the
# extension and would call it text/plain.
mimetypes.add_type("application/manifest+json", ".webmanifest")

app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)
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
app.add_middleware(AuditContext)
app.add_middleware(ProductionHosts, settings=settings)
app.add_middleware(RequestBodyLimits)
# Starlette places the last registered middleware outermost, so even routing
# errors and responses produced by the other middleware receive the policy.
app.add_middleware(SecurityHeaders)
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
app.include_router(assistant_router)


@app.get("/", include_in_schema=False)
def frontend():
    return FileResponse(FRONTEND / "landing.html", headers={"Cache-Control": "no-cache"})


@app.get("/login", include_in_schema=False)
@app.get("/app", include_in_schema=False)
def product_entry():
    return FileResponse(FRONTEND / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/download", include_in_schema=False)
def desktop_download_page():
    return FileResponse(FRONTEND / "downloads.html", headers={"Cache-Control": "no-cache"})


@app.get("/downloads/macos", include_in_schema=False)
def download_macos():
    if not settings.desktop_macos_url:
        raise HTTPException(status_code=503, detail="The macOS installer is not published yet")
    return RedirectResponse(settings.desktop_macos_url, status_code=307)


@app.get("/downloads/windows", include_in_schema=False)
def download_windows():
    if not settings.desktop_windows_url:
        raise HTTPException(status_code=503, detail="The Windows installer is not published yet")
    return RedirectResponse(settings.desktop_windows_url, status_code=307)


@app.get("/downloads/availability", include_in_schema=False)
def download_availability():
    return {
        "macos": bool(settings.desktop_macos_url),
        "windows": bool(settings.desktop_windows_url),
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


@app.get("/health")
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
