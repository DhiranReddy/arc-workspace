"""Production configuration checks that never echo secret values."""

from dataclasses import dataclass
from email.utils import parseaddr
from ipaddress import ip_address
from urllib.parse import parse_qs, urlparse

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


def _https_artifact_url(value: str, suffix: str) -> bool:
    if not _https_url(value):
        return False
    try:
        return urlparse(value).path.lower().endswith(suffix)
    except ValueError:
        return False


def _postgres_tls(value: str) -> bool:
    try:
        url = urlparse(value)
        mode = parse_qs(url.query).get("sslmode", [""])[0].lower()
        return url.scheme in {"postgres", "postgresql"} and mode in {
            "require",
            "verify-ca",
            "verify-full",
        }
    except ValueError:
        return False


def _mongo_durable_tls(value: str) -> bool:
    try:
        url = urlparse(value)
        if url.scheme == "mongodb+srv":
            return bool(url.hostname)
        query = {key.lower(): values for key, values in parse_qs(url.query).items()}
        tls = (query.get("tls") or query.get("ssl") or [""])[0].lower() == "true"
        replica = bool((query.get("replicaset") or [""])[0])
        return url.scheme == "mongodb" and bool(url.hostname) and tls and replica
    except ValueError:
        return False


def _sentry_dsn(value: str) -> bool:
    try:
        url = urlparse(value)
        return bool(
            url.scheme == "https"
            and url.hostname
            and url.username
            and url.path.strip("/")
            and not url.fragment
        )
    except ValueError:
        return False


def _strong_auth_secret(value: str) -> bool:
    # Generated URL-safe tokens easily satisfy both bounds. Diversity catches
    # padded words and repeated characters without ever rendering the secret.
    return len(value) >= 48 and len(set(value)) >= 16


def _sender_address(value: str) -> bool:
    if "\r" in value or "\n" in value:
        return False
    _, address = parseaddr(value)
    if not address or address.count("@") != 1:
        return False
    local, domain = address.rsplit("@", 1)
    return bool(local and "." in domain and not domain.startswith(".") and not domain.endswith("."))


def _exact_host(value: str) -> bool:
    try:
        return bool(
            value
            and value == value.lower()
            and urlparse(f"//{value}").hostname == value
            and not any(mark in value for mark in ("*", "/", "@"))
        )
    except ValueError:
        return False


def _exact_proxy_ips(value: str) -> bool:
    entries = [item.strip() for item in value.split(",") if item.strip()]
    if not entries or "*" in entries:
        return False
    try:
        return all(str(ip_address(item)) == item for item in entries)
    except ValueError:
        return False


def _credential_pair(name: str, client_id: str, secret: str, blockers: list[str]) -> bool:
    if bool(client_id) != bool(secret):
        blockers.append(f"{name} OAuth needs both its client ID and client secret")
    return bool(client_id and secret)


def deployment_report(config: Settings) -> DeploymentReport:
    blockers: list[str] = []
    warnings: list[str] = []

    if config.web_concurrency != 1:
        blockers.append(
            "WEB_CONCURRENCY must be 1; production currently supports one worker and one instance"
        )

    databases = int(bool(config.database_url)) + int(bool(config.mongodb_url))
    if databases == 0:
        blockers.append("configure DATABASE_URL or MONGODB_URL for durable storage")
    elif databases > 1:
        blockers.append("configure only one durable database; PostgreSQL and MongoDB are both set")
    if config.database_url and not _postgres_tls(config.database_url):
        blockers.append("DATABASE_URL must require verified or encrypted PostgreSQL TLS")
    if config.mongodb_url and not _mongo_durable_tls(config.mongodb_url):
        blockers.append(
            "MONGODB_URL must use TLS and a replica set, or a mongodb+srv cluster URL"
        )
    if not _https_origin(config.public_url):
        blockers.append("PUBLIC_URL must be one HTTPS origin without a path, query or credentials")
    if config.frontend_url and not _https_origin(config.frontend_url):
        blockers.append(
            "FRONTEND_URL must be one HTTPS origin without a path, query or credentials"
        )
    if any(not _https_origin(origin) for origin in config.allowed_cors_origins):
        blockers.append("CORS_ORIGINS must contain only exact HTTPS origins")
    trusted = [host.strip() for host in config.trusted_hosts.split(",") if host.strip()]
    if any(not _exact_host(host) for host in trusted):
        blockers.append("TRUSTED_HOSTS must contain comma-separated exact hostnames")
    if not config.client_ip_header and not _exact_proxy_ips(config.forwarded_allow_ips):
        blockers.append(
            "FORWARDED_ALLOW_IPS must contain the exact IP address of each trusted proxy, "
            "or set CLIENT_IP_HEADER where the platform edge overwrites it"
        )
    if not _strong_auth_secret(config.auth_secret):
        blockers.append("AUTH_SECRET must be a randomly generated value of at least 48 characters")
    if config.database_url and config.database_auto_migrate:
        blockers.append("run PostgreSQL migrations separately and set DATABASE_AUTO_MIGRATE=false")

    if config.email_provider == "smtp":
        if not config.smtp_host:
            blockers.append(
                "configure SMTP_HOST so invitations and password recovery are delivered"
            )
        if bool(config.smtp_username) != bool(config.smtp_password):
            blockers.append(
                "SMTP_USERNAME and SMTP_PASSWORD must either both be set or both be empty"
            )
    elif not (config.resend_api_key and config.resend_api_key.strip()):
        blockers.append(
            "configure RESEND_API_KEY so invitations and password recovery are delivered"
        )
    if (
        not _sender_address(config.email_from)
        or "@example." in config.email_from.lower()
        or "@localhost" in config.email_from.lower()
    ):
        blockers.append("EMAIL_FROM must be one valid address on a verified sender domain")
    if config.app_version.strip().lower() in {"", "dev", "latest"}:
        blockers.append("APP_VERSION must identify the deployed release or commit")
    if config.log_format != "json":
        blockers.append("set LOG_FORMAT=json for production log collection")
    if config.desktop_enabled:
        if not _https_url(config.desktop_download_url):
            blockers.append("DESKTOP_DOWNLOAD_URL must be an HTTPS release URL")
        if not _https_artifact_url(config.desktop_macos_url, ".dmg"):
            blockers.append("DESKTOP_MACOS_URL must be an HTTPS .dmg installer URL")
        if not _https_artifact_url(config.desktop_windows_url, ".exe"):
            blockers.append("DESKTOP_WINDOWS_URL must be an HTTPS .exe installer URL")
    if not _sentry_dsn(config.sentry_dsn):
        blockers.append("configure a complete HTTPS SENTRY_DSN for production error reporting")
    if config.ai_enabled and config.model_provider == "nvidia" and not config.nvidia_api_key:
        blockers.append("configure NVIDIA_API_KEY or deliberately disable hosted AI")
    if config.ai_enabled and config.model_provider == "anthropic" and not config.anthropic_api_key:
        blockers.append("configure ANTHROPIC_API_KEY or deliberately disable hosted AI")
    if config.ai_enabled and config.model_provider in {"anthropic", "nvidia"}:
        if config.ai_provider_data_retention_days is None:
            blockers.append(
                "record approved AI_PROVIDER_DATA_RETENTION_DAYS "
                "for the hosted provider account"
            )
        if "@" not in config.ai_data_owner or any(char.isspace() for char in config.ai_data_owner):
            blockers.append("AI_DATA_OWNER must be a monitored owner email for hosted AI data use")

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
    if config.receipt_uploads_enabled:
        if not config.receipt_scan_required:
            blockers.append("RECEIPT_SCAN_REQUIRED must be true when receipt uploads are enabled")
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
