import logging

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import FRONTEND, settings
from .routers.auth import router as auth_router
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

app = FastAPI(title=settings.app_name, version="0.1.0")
app.mount("/static", StaticFiles(directory=FRONTEND), name="static")
app.include_router(auth_router)
app.include_router(projects_router)
app.include_router(sprints_router)
app.include_router(memory_router)


@app.get("/", include_in_schema=False)
def frontend():
    return FileResponse(FRONTEND / "index.html")


@app.get("/health")
def health() -> dict[str, str]:
    # Reports the store that was actually built, not the one that was configured.
    return {"status": "ok", "database": "mongodb" if isinstance(store, MongoStore) else "memory"}
