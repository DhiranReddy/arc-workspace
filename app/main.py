from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import FRONTEND, settings
from .routers.auth import router as auth_router
from .routers.projects import router as projects_router
from .routers.sprints import router as sprints_router
from .store import MongoStore, store

app = FastAPI(title=settings.app_name, version="0.1.0")
app.mount("/static", StaticFiles(directory=FRONTEND), name="static")
app.include_router(auth_router)
app.include_router(projects_router)
app.include_router(sprints_router)


@app.get("/", include_in_schema=False)
def frontend():
    return FileResponse(FRONTEND / "index.html")


@app.get("/health")
def health() -> dict[str, str]:
    # Reports the store that was actually built, not the one that was configured.
    return {"status": "ok", "database": "mongodb" if isinstance(store, MongoStore) else "memory"}
