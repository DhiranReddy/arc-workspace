"""Knowing when the server is unwell: logs a collector can read, errors sent to
Sentry when there is somewhere to send them, and a health check that looks."""

import json
import logging
from datetime import UTC, datetime

from .config import settings

logger = logging.getLogger(__name__)


class JsonLines(logging.Formatter):
    """One JSON object a line: what a log collector can search without parsing prose."""

    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "at": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": record.getMessage(),
            "version": settings.app_version,
        }
        if record.exc_info:
            entry["error"] = self.formatException(record.exc_info)
        return json.dumps(entry)


def start_logging() -> None:
    # Without a handler on the root logger, uvicorn drops everything this package
    # logs at INFO -- including the invitation and password-reset links the
    # emailer falls back to printing when SMTP is not configured.
    handler = logging.StreamHandler()
    handler.setFormatter(
        JsonLines()
        if settings.log_format == "json"
        else logging.Formatter("%(levelname)s:     %(name)s - %(message)s")
    )
    logging.basicConfig(level=logging.INFO, handlers=[handler], force=True)


def start_error_reports() -> bool:
    """Send unhandled errors, and logged ones, to Sentry. False when not set up."""
    if not settings.sentry_dsn:
        return False
    try:
        import sentry_sdk
    except ImportError:
        logger.warning(
            "SENTRY_DSN is set but sentry-sdk is not installed: pip install '.[observability]'"
        )
        return False
    sentry_sdk.init(
        dsn=settings.sentry_dsn,
        release=settings.app_version,
        # People's names, emails and what they wrote stay out of error reports.
        send_default_pii=False,
        traces_sample_rate=0.0,
    )
    return True
