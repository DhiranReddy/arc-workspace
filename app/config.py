from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PLACEHOLDER_SECRET = "replace-with-a-long-random-secret"
# Resolved from this file, not the working directory, so the app runs from anywhere.
FRONTEND = Path(__file__).resolve().parent.parent / "frontend"


class Settings(BaseSettings):
    app_name: str = "AI Auto Scrum"
    mongodb_url: str | None = None
    mongodb_database: str = "ai_auto_scrum"
    auth_secret: str = Field(min_length=32)
    # Optional. Without it the sprint narrative falls back to a rule-based summary.
    anthropic_api_key: str | None = None
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    email_from: str = "AI Auto Scrum <no-reply@example.com>"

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


settings = Settings()
