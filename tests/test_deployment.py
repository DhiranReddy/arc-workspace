from cryptography.fernet import Fernet

from app.config import Settings
from app.deployment import deployment_report, ensure_production_ready


def configured(**changes) -> Settings:
    values = {
        "environment": "production",
        "auth_secret": "a" * 48,
        "database_url": "postgresql://arc@db.example.com/arc?sslmode=require",
        "database_auto_migrate": False,
        "public_url": "https://arc.example.com",
        "smtp_host": "smtp.example.com",
        "smtp_username": "arc",
        "smtp_password": "secret",
        "email_from": "Arc <mail@arc.example.com>",
        "desktop_download_url": "https://downloads.example.com",
        "sentry_dsn": "https://key@sentry.example.com/1",
        "log_format": "json",
        "app_version": "2026.10.25",
        "anthropic_api_key": "configured",
    }
    values.update(changes)
    return Settings(_env_file=None, **values)


def test_complete_production_configuration_is_ready() -> None:
    report = deployment_report(configured())
    assert report.blockers == ()


def test_report_rejects_unsafe_production_defaults_without_echoing_secrets() -> None:
    secret = "do-not-print-this-secret"
    report = deployment_report(
        configured(
            database_url=None,
            database_auto_migrate=True,
            public_url="http://arc.example.com/path",
            smtp_host=None,
            smtp_username="user",
            smtp_password=None,
            email_from="Arc <mail@example.com>",
            desktop_download_url="",
            sentry_dsn="",
            log_format="text",
            app_version="dev",
            anthropic_api_key=None,
            google_client_id="id",
            google_client_secret=secret,
            calendar_encryption_key="invalid",
        )
    )
    rendered = " ".join((*report.blockers, *report.warnings))
    assert not report.ready
    assert secret not in rendered
    assert "durable storage" in rendered
    assert "PUBLIC_URL" in rendered
    assert "CALENDAR_ENCRYPTION_KEY" in rendered


def test_partial_oauth_pair_and_two_databases_are_blockers() -> None:
    report = deployment_report(
        configured(
            mongodb_url="mongodb://mongo:27017/?replicaSet=arc",
            github_client_id="id",
            github_client_secret="",
        )
    )
    assert any("only one durable database" in item for item in report.blockers)
    assert any("GitHub OAuth" in item for item in report.blockers)


def test_calendar_providers_require_a_valid_encryption_key() -> None:
    report = deployment_report(
        configured(
            microsoft_client_id="id",
            microsoft_client_secret="secret",
            calendar_encryption_key=Fernet.generate_key().decode(),
        )
    )
    assert not any("CALENDAR_ENCRYPTION_KEY" in item for item in report.blockers)


def test_only_production_startup_is_enforced() -> None:
    unsafe = Settings(_env_file=None, environment="development", auth_secret="a" * 32)
    ensure_production_ready(unsafe)

    unsafe = unsafe.model_copy(update={"environment": "production"})
    try:
        ensure_production_ready(unsafe)
    except RuntimeError as error:
        assert "Production configuration is unsafe" in str(error)
    else:
        raise AssertionError("unsafe production settings were accepted")
