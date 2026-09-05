from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "AI Auto Scrum"
    mongodb_url: str | None = None
    mongodb_database: str = "ai_auto_scrum"
    auth_secret: str = "change-this-development-secret"
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    email_from: str = "AI Auto Scrum <no-reply@example.com>"

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8")


settings = Settings()
