import os
from ipaddress import ip_address
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, ValidationError, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PLACEHOLDER_SECRET = "replace-with-a-long-random-secret"
# Resolved from this file, not the working directory, so the app runs from anywhere.
FRONTEND = Path(__file__).resolve().parent.parent / "frontend"


def _origin(value: str, field: str) -> str:
    value = value.strip()
    if not value:
        return ""
    try:
        url = urlsplit(value)
        hostname = url.hostname or ""
        port = url.port
    except ValueError as error:
        raise ValueError(f"{field} must be a valid origin") from error
    try:
        if "\\" in value or "%" in hostname or any(char.isspace() for char in value):
            raise ValueError
        hostname = (
            ip_address(hostname).compressed
            if ":" in hostname
            else hostname.encode("idna").decode("ascii").lower()
        )
    except (ValueError, UnicodeError) as error:
        raise ValueError(f"{field} must be a valid origin") from error
    local_http = url.scheme == "http" and hostname in {"localhost", "127.0.0.1", "::1"}
    if (
        (url.scheme != "https" and not local_http)
        or not hostname
        or url.username
        or url.password
        or url.path not in ("", "/")
        or url.query
        or url.fragment
    ):
        raise ValueError(f"{field} must be a credential-free HTTPS origin without a path")
    if port == (443 if url.scheme == "https" else 80):
        port = None
    authority = f"[{hostname}]" if ":" in hostname else hostname
    return f"{url.scheme}://{authority}{f':{port}' if port else ''}"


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
    # Hosted/local AI is an explicit deployable capability. Turning it off
    # makes every project Rules mode even if its saved preference was AI mode,
    # so a web pilot cannot accidentally send data to a provider.
    ai_enabled: bool = True
    # NVIDIA's hosted OpenAI-compatible endpoint is the default. Anthropic and
    # local MLX remain selectable alternatives; Rules mode needs no provider.
    model_provider: Literal["nvidia", "anthropic", "local"] = "nvidia"
    nvidia_api_key: str | None = None
    nvidia_model: str = "nvidia/nemotron-3.5-lightning-30b-a3b"
    anthropic_api_key: str | None = None
    anthropic_model: str = "claude-opus-5"
    # Keep model calls predictable in latency and spend. The provider SDK may
    # retry transient failures, but never beyond this small explicit bound.
    model_timeout_seconds: float = Field(default=30.0, ge=1.0, le=120.0)
    model_max_retries: int = Field(default=1, ge=0, le=2)
    model_max_input_chars: int = Field(default=120_000, ge=1_000, le=500_000)
    model_max_output_tokens: int = Field(default=4_000, ge=1, le=8_000)
    model_max_concurrent_streams: int = Field(default=4, ge=1, le=32)
    # Every hosted request reserves its maximum input/output allowance against
    # its organization (or a standalone project's) UTC-day budget. The ceiling
    # is deliberately an upper bound rather than a provider-price estimate so
    # it remains safe when a provider changes prices or usage reporting.
    ai_scope_daily_requests: int = Field(default=250, ge=1, le=100_000)
    ai_scope_daily_reserved_tokens: int = Field(default=500_000, ge=1_000, le=100_000_000)
    ai_scope_max_concurrent_calls: int = Field(default=8, ge=1, le=128)
    max_projects_per_organization: int = Field(default=250, ge=1, le=10_000)
    max_stories_per_project: int = Field(default=20_000, ge=1, le=1_000_000)
    max_account_export_bytes: int = Field(default=25_000_000, ge=1_000_000, le=500_000_000)
    # These are an explicit release record for hosted-provider data handling.
    # They describe the approved provider/account setting; Arc never sends
    # prompts to a provider when AI is disabled or a project selects Rules mode.
    ai_provider_data_retention_days: int | None = Field(default=None, ge=0, le=3650)
    ai_data_owner: str = ""
    local_model: str = "mlx-community/Qwen2.5-7B-Instruct-4bit"
    # A small model is slow, so this caps what any one call may generate.
    local_model_max_tokens: int = 1200
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_security: Literal["starttls", "ssl"] = "starttls"
    smtp_username: str | None = None
    smtp_password: str | None = None
    email_provider: Literal["smtp", "resend"] = "smtp"
    resend_api_key: str | None = None
    email_from: str = "Arc <no-reply@example.com>"
    # Where the app is reached, so emails can carry whole links. Paths alone without it.
    public_url: str = ""
    # Optional separate browser origin when the static frontend is deployed apart.
    frontend_url: str = ""
    # Additional exact browser origins, comma-separated; never use a wildcard.
    cors_origins: str = ""
    # Extra exact Host header names for internal load-balancer probes. The
    # public hostname is always derived from PUBLIC_URL in production.
    trusted_hosts: str = ""
    # Exact reverse-proxy IPs allowed to set X-Forwarded-For. Uvicorn reads the
    # same FORWARDED_ALLOW_IPS variable before the request reaches the app.
    forwarded_allow_ips: str = ""
    # Behind a platform whose edge overwrites a client-address header on every
    # request (Render via Cloudflare), read the caller from that header instead
    # of trusting proxy IPs that the platform does not publish.
    client_ip_header: Literal["", "cf-connecting-ip"] = ""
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
    # "Add to Slack": a Slack app with the incoming-webhook scope and
    # PUBLIC_URL/integrations/slack/callback as its redirect address.
    slack_client_id: str = ""
    slack_client_secret: str = ""
    # Where people download the desktop app -- a release page -- offered in the
    # sidebar. Empty: the sidebar offers installing from the browser instead.
    desktop_download_url: str = ""
    # Keep platform links empty until signed artifacts have actually been
    # published. The download page then presents an honest unavailable state
    # instead of sending visitors to a broken release URL.
    desktop_macos_url: str = ""
    desktop_windows_url: str = ""
    # Capabilities are enabled by default for local development so existing
    # expense workflows remain usable. Production manifests opt in explicitly
    # after the supporting service and signed artifacts are ready.
    desktop_enabled: bool = False
    receipt_uploads_enabled: bool = True
    # Where errors are reported: a Sentry DSN (pip install '.[observability]').
    # Empty: they are logged, and only logged.
    sentry_dsn: str = ""
    # "json" writes one JSON object a line, for a log collector to read.
    log_format: Literal["text", "json"] = "text"
    # Deployment build identity (git SHA/tag), reported by /health and telemetry.
    # Backend/API semantic version lives in app.version; desktop versions independently.
    # Render provides the deployed commit; APP_VERSION still wins when set.
    app_version: str = os.environ.get("RENDER_GIT_COMMIT", "dev")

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

    @field_validator("frontend_url")
    @classmethod
    def validate_frontend_url(cls, value: str) -> str:
        return _origin(value, "FRONTEND_URL")

    @field_validator("cors_origins")
    @classmethod
    def validate_cors_origins(cls, value: str) -> str:
        origins = [_origin(item, "CORS_ORIGINS") for item in value.split(",") if item.strip()]
        if len(set(origins)) != len(origins):
            raise ValueError("CORS_ORIGINS cannot contain duplicate origins")
        return ",".join(origins)

    @property
    def allowed_cors_origins(self) -> list[str]:
        return list(dict.fromkeys(filter(None, [self.frontend_url, *self.cors_origins.split(",")])))


def load_settings() -> Settings:
    try:
        return Settings()
    except ValidationError as error:
        fields = sorted({str(item["loc"][0]) for item in error.errors() if item.get("loc")})
        raise RuntimeError("Invalid application settings: " + ", ".join(fields)) from None


settings = load_settings()
