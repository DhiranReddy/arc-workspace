from pathlib import Path
from typing import Literal

from pydantic import Field, ValidationError, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PLACEHOLDER_SECRET = "replace-with-a-long-random-secret"
# Resolved from this file, not the working directory, so the app runs from anywhere.
FRONTEND = Path(__file__).resolve().parent.parent / "frontend"


class Settings(BaseSettings):
    app_name: str = "Arc"
    environment: Literal["development", "test", "production"] = "development"
    web_concurrency: int = Field(default=1, ge=1)
    database_url: str | None = None
    database_auto_migrate: bool = True
    mongodb_url: str | None = None
    mongodb_database: str = "ai_auto_scrum"
    mongodb_server_selection_timeout_ms: int = Field(default=5000, ge=1000, le=60000)
    auth_secret: str = Field(min_length=32)
    # Which model answers: "anthropic" (needs a key) or "local" (a Hugging Face
    # model through MLX, for trying the product out without one). Neither is
    # required: everything falls back to its rule-based path.
    model_provider: Literal["anthropic", "local"] = "anthropic"
    anthropic_api_key: str | None = None
    anthropic_model: str = "claude-opus-5"
    # Keep model calls predictable in latency and spend. The provider SDK may
    # retry transient failures, but never beyond this small explicit bound.
    model_timeout_seconds: float = Field(default=30.0, ge=1.0, le=120.0)
    model_max_retries: int = Field(default=1, ge=0, le=2)
    model_max_input_chars: int = Field(default=120_000, ge=1_000, le=500_000)
    model_max_output_tokens: int = Field(default=4_000, ge=1, le=8_000)
    model_max_concurrent_streams: int = Field(default=4, ge=1, le=32)
    local_model: str = "mlx-community/Qwen2.5-7B-Instruct-4bit"
    # A small model is slow, so this caps what any one call may generate.
    local_model_max_tokens: int = 1200
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_security: Literal["starttls", "ssl"] = "starttls"
    smtp_username: str | None = None
    smtp_password: str | None = None
    email_from: str = "Arc <no-reply@example.com>"
    # Where the app is reached, so emails can carry whole links. Paths alone without it.
    public_url: str = ""
    # Extra exact Host header names for internal load-balancer probes. The
    # public hostname is always derived from PUBLIC_URL in production.
    trusted_hosts: str = ""
    # Exact reverse-proxy IPs allowed to set X-Forwarded-For. Uvicorn reads the
    # same FORWARDED_ALLOW_IPS variable before the request reaches the app.
    forwarded_allow_ips: str = ""
    # The in-process job that posts standups and sends journal reminders. Off
    # for tests, and for every worker but one if you would rather not rely on
    # the sent-once record to keep them from doubling up.
    scheduler_enabled: bool = True
    receipt_scan_required: bool = False
    receipt_scan_host: str = ""
    receipt_scan_port: int = Field(default=3310, ge=1, le=65535)
    # Sign in with Google or GitHub: an OAuth app's id and secret each, with
    # PUBLIC_URL/auth/oauth/<provider>/callback as its redirect address. A
    # provider shows on the sign-in page only when both are set.
    google_client_id: str = ""
    google_client_secret: str = ""
    github_client_id: str = ""
    github_client_secret: str = ""
    # A dedicated Fernet key: never expose refresh tokens or reuse AUTH_SECRET.
    calendar_encryption_key: str = ""
    microsoft_client_id: str = ""
    microsoft_client_secret: str = ""
    # Where people download the desktop app -- a release page -- offered in the
    # sidebar. Empty: the sidebar offers installing from the browser instead.
    desktop_download_url: str = ""
    # Keep platform links empty until signed artifacts have actually been
    # published. The download page then presents an honest unavailable state
    # instead of sending visitors to a broken release URL.
    desktop_macos_url: str = ""
    desktop_windows_url: str = ""
    # Where errors are reported: a Sentry DSN (pip install '.[observability]').
    # Empty: they are logged, and only logged.
    sentry_dsn: str = ""
    # "json" writes one JSON object a line, for a log collector to read.
    log_format: Literal["text", "json"] = "text"
    # Deployment build identity (git SHA/tag), reported by /health and telemetry.
    # Backend/API semantic version lives in app.version; desktop versions independently.
    app_version: str = "dev"

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8")

    @field_validator("auth_secret")
    @classmethod
    def reject_placeholder_secret(cls, value: str) -> str:
        if value == PLACEHOLDER_SECRET:
            raise ValueError(
                "AUTH_SECRET is still the .env.example placeholder. "
                "Generate one with: python -c 'import secrets; print(secrets.token_urlsafe(48))'"
            )
        return value


def load_settings() -> Settings:
    try:
        return Settings()
    except ValidationError as error:
        fields = sorted({str(item["loc"][0]) for item in error.errors() if item.get("loc")})
        raise RuntimeError("Invalid application settings: " + ", ".join(fields)) from None


settings = load_settings()
