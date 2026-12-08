from cryptography.fernet import Fernet

from app.config import Settings
from app.deployment import deployment_report, ensure_production_ready


def configured(**changes) -> Settings:
    values = {
        "environment": "production",
        "auth_secret": "A7v!mQ2#zL9@pR4$xT8&cN5*eK1-wY6_uI3+sD0=fH2%jB9X",
        "database_url": "postgresql://arc@db.example.com/arc?sslmode=require",
        "database_auto_migrate": False,
        "public_url": "https://arc.example.com",
        "forwarded_allow_ips": "10.0.0.10",
        "smtp_host": "smtp.example.com",
        "smtp_username": "arc",
        "smtp_password": "secret",
        "email_from": "Arc <mail@arc.example.com>",
        "desktop_download_url": "https://downloads.example.com",
        "desktop_macos_url": "https://downloads.example.com/Arc-macOS.dmg",
        "desktop_windows_url": "https://downloads.example.com/Arc-Windows.exe",
        "sentry_dsn": "https://key@sentry.example.com/1",
        "log_format": "json",
        "app_version": "2026.10.25",
        "model_provider": "nvidia",
        "nvidia_api_key": "configured",
        "ai_provider_data_retention_days": 0,
        "ai_data_owner": "privacy@arc.example.com",
        "receipt_scan_required": True,
        "receipt_uploads_enabled": True,
        "desktop_enabled": True,
        "receipt_scan_host": "clamav",
    }
    values.update(changes)
    return Settings(_env_file=None, **values)


def test_complete_production_configuration_is_ready() -> None:
    report = deployment_report(configured())
    assert report.blockers == ()


def test_resend_configuration_does_not_require_smtp_credentials() -> None:
    report = deployment_report(
        configured(
            email_provider="resend",
            resend_api_key="re_test",
            smtp_host=None,
            smtp_username=None,
            smtp_password=None,
        )
    )

    assert report.blockers == ()


def test_resend_production_requires_its_api_key() -> None:
    report = deployment_report(
        configured(
            email_provider="resend",
            resend_api_key=None,
            smtp_host="",
            smtp_username=None,
            smtp_password=None,
        )
    )

    assert any("RESEND_API_KEY" in item for item in report.blockers)
    assert not any("SMTP_HOST" in item for item in report.blockers)


def test_web_only_production_does_not_require_disabled_desktop_or_receipt_services() -> None:
    report = deployment_report(
        configured(
            desktop_enabled=False,
            desktop_download_url="",
            desktop_macos_url="",
            desktop_windows_url="",
            receipt_uploads_enabled=False,
            receipt_scan_required=False,
            receipt_scan_host="",
        )
    )
    assert report.blockers == ()


def test_rules_only_production_does_not_require_a_model_provider_or_ai_approval_record() -> None:
    report = deployment_report(
        configured(
            ai_enabled=False,
            nvidia_api_key=None,
            anthropic_api_key=None,
            ai_provider_data_retention_days=None,
            ai_data_owner="",
        )
    )

    assert report.blockers == ()


def test_hosted_ai_requires_approved_retention_and_a_monitored_owner() -> None:
    report = deployment_report(configured(ai_provider_data_retention_days=None, ai_data_owner=""))

    assert any("AI_PROVIDER_DATA_RETENTION_DAYS" in item for item in report.blockers)
    assert any("AI_DATA_OWNER" in item for item in report.blockers)


def test_nvidia_hosted_ai_requires_its_api_key() -> None:
    report = deployment_report(configured(nvidia_api_key=None))

    assert any("NVIDIA_API_KEY" in item for item in report.blockers)


def test_production_preflight_rejects_multiple_workers() -> None:
    report = deployment_report(configured(web_concurrency=2))
    assert any("WEB_CONCURRENCY must be 1" in item for item in report.blockers)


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
            desktop_macos_url="",
            desktop_windows_url="",
            sentry_dsn="",
            log_format="text",
            app_version="dev",
            nvidia_api_key=None,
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
    assert "DESKTOP_MACOS_URL" in rendered
    assert "DESKTOP_WINDOWS_URL" in rendered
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


def test_production_databases_require_encrypted_transaction_capable_connections() -> None:
    postgres = deployment_report(
        configured(database_url="postgresql://arc:secret@db.example.com/arc")
    )
    mongo = deployment_report(
        configured(
            database_url=None,
            mongodb_url="mongodb://arc:secret@mongo.example.com/arc?replicaSet=arc",
        )
    )
    secure_mongo = deployment_report(
        configured(
            database_url=None,
            mongodb_url=(
                "mongodb://arc:secret@mongo.example.com/arc?replicaSet=arc&tls=true"
            ),
        )
    )
    srv_mongo = deployment_report(
        configured(database_url=None, mongodb_url="mongodb+srv://arc:secret@cluster.example.com/arc")
    )

    assert any("PostgreSQL TLS" in item for item in postgres.blockers)
    assert any("TLS and a replica set" in item for item in mongo.blockers)
    assert not any("MONGODB_URL" in item for item in secure_mongo.blockers)
    assert not any("MONGODB_URL" in item for item in srv_mongo.blockers)


def test_platform_downloads_must_point_to_expected_installer_types() -> None:
    report = deployment_report(
        configured(
            desktop_macos_url="https://downloads.example.com/releases/latest",
            desktop_windows_url="https://downloads.example.com/Arc-Windows.msi",
        )
    )

    assert any("HTTPS .dmg" in item for item in report.blockers)
    assert any("HTTPS .exe" in item for item in report.blockers)


def test_sentry_dsn_requires_host_public_key_and_project() -> None:
    for dsn in ("https://", "https://sentry.example.com/1", "https://key@sentry.example.com"):
        report = deployment_report(configured(sentry_dsn=dsn))
        assert any("complete HTTPS SENTRY_DSN" in item for item in report.blockers)

    report = deployment_report(configured(sentry_dsn="https://key@sentry.example.com/1"))
    assert not any("SENTRY_DSN" in item for item in report.blockers)


def test_sender_must_be_one_valid_address_without_injected_headers() -> None:
    for sender in (
        "not-an-address",
        "Arc <mail@localhost>",
        "Arc <mail@arc.example.com>\nBcc: attacker@example.net",
    ):
        report = deployment_report(configured(email_from=sender))
        assert any("EMAIL_FROM" in item for item in report.blockers)

    report = deployment_report(configured(email_from="Arc Mail <mail@arc.example.com>"))
    assert not any("EMAIL_FROM" in item for item in report.blockers)


def test_production_rejects_predictable_session_signing_secrets_without_echoing_them() -> None:
    weak = "do-not-echo-" + "x" * 60
    report = deployment_report(configured(auth_secret=weak))
    rendered = " ".join(report.blockers)

    assert "AUTH_SECRET" in rendered
    assert weak not in rendered


def test_trusted_hosts_accept_exact_names_only() -> None:
    valid = deployment_report(configured(trusted_hosts="probe.internal,api.internal"))
    invalid = deployment_report(configured(trusted_hosts="*.example.com,https://probe.internal"))

    assert not any("TRUSTED_HOSTS" in item for item in valid.blockers)
    assert any("TRUSTED_HOSTS" in item for item in invalid.blockers)


def test_forwarded_headers_are_trusted_only_from_exact_proxy_ips() -> None:
    for unsafe in ("", "*", "10.0.0.0/8", "proxy.internal", "10.0.0.10,not-an-ip"):
        report = deployment_report(configured(forwarded_allow_ips=unsafe))
        assert any("FORWARDED_ALLOW_IPS" in item for item in report.blockers)

    report = deployment_report(configured(forwarded_allow_ips="10.0.0.10,2001:db8::10"))
    assert not any("FORWARDED_ALLOW_IPS" in item for item in report.blockers)


def test_an_edge_client_ip_header_replaces_unpublished_proxy_ips() -> None:
    report = deployment_report(
        configured(forwarded_allow_ips="", client_ip_header="cf-connecting-ip")
    )
    assert not any("FORWARDED_ALLOW_IPS" in item for item in report.blockers)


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
