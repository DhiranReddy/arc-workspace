import asyncio
import logging
import mimetypes
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import live
from .config import FRONTEND, settings
from .live import AnnounceChanges
from .routers.account import router as account_router
from .routers.assistant import router as assistant_router
from .routers.attachments import router as attachments_router
from .routers.auth import router as auth_router
from .routers.epics import router as epics_router
from .routers.integrations import router as integrations_router
from .routers.memory import router as memory_router
from .routers.projects import router as projects_router
from .routers.sprints import router as sprints_router
from .store import MongoStore, store

# Without a handler on the root logger, uvicorn drops everything this package
# logs at INFO -- including the invitation and password-reset links the emailer
# falls back to printing when SMTP is not configured. They were being written
# into a void, which made local password recovery impossible.
logging.basicConfig(
    level=logging.INFO,
    format="%(levelname)s:     %(name)s - %(message)s",
)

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
    if isinstance(store, MongoStore):
        live.relay_through(store.database)
    ticker = asyncio.create_task(_every_minute()) if settings.scheduler_enabled else None
    yield
    if ticker:
        ticker.cancel()


# Browsers want a manifest served as one; Python's table does not know the
# extension and would call it text/plain.
mimetypes.add_type("application/manifest+json", ".webmanifest")

app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=FRONTEND), name="static")
# Pages watching a project hear when it changes, and re-read it.
app.add_middleware(AnnounceChanges)
app.include_router(auth_router)
app.include_router(account_router)
app.include_router(projects_router)
app.include_router(sprints_router)
app.include_router(epics_router)
app.include_router(attachments_router)
app.include_router(memory_router)
app.include_router(integrations_router)
app.include_router(assistant_router)


@app.get("/", include_in_schema=False)
def frontend():
    return FileResponse(FRONTEND / "index.html")


@app.get("/reset-password", include_in_schema=False)
@app.get("/verify-email", include_in_schema=False)
@app.get("/stories/{issue_id}", include_in_schema=False)
def emailed_link():
    # Where the links in emails land. The page reads the token from the query
    # and does the rest; these paths used to answer 404, so a forgotten
    # password could not be reset from the product at all.
    return FileResponse(FRONTEND / "index.html")


@app.get("/health")
def health() -> dict[str, str]:
    # Reports the store that was actually built, not the one that was configured.
    return {"status": "ok", "database": "mongodb" if isinstance(store, MongoStore) else "memory"}
