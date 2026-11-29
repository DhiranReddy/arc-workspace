from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.main import app


def test_cors_is_credentialed_but_restricted_to_explicit_origins() -> None:
    cors = next(
        middleware for middleware in app.user_middleware if middleware.cls is CORSMiddleware
    )

    assert cors.kwargs["allow_origins"] == settings.allowed_cors_origins
    assert "*" not in cors.kwargs["allow_origins"]
    assert cors.kwargs["allow_credentials"] is True
    assert {"Authorization", "Content-Type", "X-Operation-ID"} <= set(cors.kwargs["allow_headers"])
