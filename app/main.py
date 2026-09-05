from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import settings
from .routers.auth import router as auth_router
from .routers.legacy import router as legacy_router
from .routers.projects import router as projects_router
from .routers.sprints import router as sprints_router

app = FastAPI(title=settings.app_name, version="0.1.0")
app.mount("/static", StaticFiles(directory="frontend"), name="static")
app.include_router(auth_router)
app.include_router(projects_router)
app.include_router(sprints_router)
app.include_router(legacy_router)


@app.get("/", include_in_schema=False)
def frontend():
    return FileResponse("frontend/index.html")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "database": "mongodb-configured" if settings.mongodb_url else "memory"}
