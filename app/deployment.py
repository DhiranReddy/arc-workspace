"""Production configuration checks that never echo secret values."""

from dataclasses import dataclass
from urllib.parse import urlparse

from cryptography.fernet import Fernet
from pydantic import ValidationError

from .config import Settings


@dataclass(frozen=True)
class DeploymentReport:
    blockers: tuple[str, ...]
    warnings: tuple[str, ...]

    @property
    def ready(self) -> bool:
        return not self.blockers


def _https_origin(value: str) -> bool:
    try:
        url = urlparse(value)
        return bool(
            url.scheme == "https"
            and url.hostname
            and not url.username
            and not url.password
            and url.path.rstrip("/") == ""
            and not url.query
            and not url.fragment
        )
    except ValueError:
        return False


def _https_url(value: str) -> bool:
    try:
        url = urlparse(value)
        return bool(
            url.scheme == "https" and url.hostname and not url.username and not url.password
        )
    except ValueError:
        return False


def _credential_pair(name: str, client_id: str, secret: str, blockers: list[str]) -> bool:
    if bool(client_id) != bool(secret):
        blockers.append(f"{name} OAuth needs both its client ID and client secret")
    return bool(client_id and secret)


def deployment_report(config: Settings) -> DeploymentReport:
    blockers: list[str] = []
    warnings: list[str] = []

    databases = int(bool(config.database_url)) + int(bool(config.mongodb_url))
    if databases == 0:
        blockers.append("configure DATABASE_URL or MONGODB_URL for durable storage")
    elif databases > 1:
        blockers.append("configure only one durable database; PostgreSQL and MongoDB are both set")
    if not _https_origin(config.public_url):
        blockers.append("PUBLIC_URL must be one HTTPS origin without a path, query or credentials")
    if config.database_url and config.database_auto_migrate:
        blockers.append("run PostgreSQL migrations separately and set DATABASE_AUTO_MIGRATE=false")

    if not config.smtp_host:
        blockers.append("configure SMTP_HOST so invitations and password recovery are delivered")
    if bool(config.smtp_username) != bool(config.smtp_password):
        blockers.append("SMTP_USERNAME and SMTP_PASSWORD must either both be set or both be empty")
    if "@example." in config.email_from.lower() or "@localhost" in config.email_from.lower():
        blockers.append("EMAIL_FROM must use a verified production sender domain")
    if config.app_version.strip().lower() in {"", "dev", "latest"}:
        blockers.append("APP_VERSION must identify the deployed release or commit")
    if config.log_format != "json":
        blockers.append("set LOG_FORMAT=json for production log collection")
    if not _https_url(config.desktop_download_url):
        blockers.append("DESKTOP_DOWNLOAD_URL must be an HTTPS release URL")
    if not config.sentry_dsn.startswith("https://"):
        blockers.append("configure an HTTPS SENTRY_DSN for production error reporting")
    if config.model_provider == "anthropic" and not config.anthropic_api_key:
        blockers.append(
            "configure ANTHROPIC_API_KEY or deliberately select the local model provider"
        )

    google = _credential_pair(
        "Google", config.google_client_id, config.google_client_secret, blockers
    )
    github = _credential_pair(
        "GitHub", config.github_client_id, config.github_client_secret, blockers
    )
    microsoft = _credential_pair(
        "Microsoft", config.microsoft_client_id, config.microsoft_client_secret, blockers
    )
    if not google:
        warnings.append("Google sign-in and calendar connection are disabled")
    if not github:
        warnings.append("GitHub sign-in is disabled")
    if not microsoft:
        warnings.append("Microsoft calendar connection is disabled")
    if google or microsoft:
        try:
            Fernet(config.calendar_encryption_key.encode())
        except (ValueError, TypeError):
            blockers.append("CALENDAR_ENCRYPTION_KEY must be a valid, stable Fernet key")
    if not config.receipt_scan_required:
        warnings.append("receipt malware scanning is not enforced")
    elif not config.receipt_scan_host:
        blockers.append("RECEIPT_SCAN_HOST is required when receipt scanning is enforced")

    return DeploymentReport(tuple(blockers), tuple(warnings))


def ensure_production_ready(config: Settings) -> None:
    if config.environment != "production":
        return
    report = deployment_report(config)
    if report.blockers:
        raise RuntimeError("Production configuration is unsafe: " + "; ".join(report.blockers))


def main() -> int:
    try:
        config = Settings()
    except ValidationError as error:
        fields = sorted({str(item["loc"][0]) for item in error.errors() if item.get("loc")})
        print("BLOCKED: invalid or missing settings: " + ", ".join(fields))
        return 1
    report = deployment_report(config)
    for problem in report.blockers:
        print(f"BLOCKED: {problem}")
    for warning in report.warnings:
        print(f"WARNING: {warning}")
    if report.ready:
        print("READY: required production configuration is present")
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
