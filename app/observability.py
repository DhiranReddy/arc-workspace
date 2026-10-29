"""Knowing when the server is unwell: logs a collector can read, errors sent to
Sentry when there is somewhere to send them, and a health check that looks."""

import json
import logging
from datetime import UTC, datetime
from urllib.parse import urlsplit, urlunsplit

from .audit_context import request_id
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
        correlation = getattr(record, "request_id", None) or request_id()
        if correlation:
            entry["request_id"] = correlation
        for field in ("http_method", "http_route", "http_status", "duration_ms"):
            value = getattr(record, field, None)
            if value is not None:
                entry[field] = value
        if record.exc_info:
            entry["error"] = self.formatException(record.exc_info)
        return json.dumps(entry)


def start_logging() -> None:
    # Without a root handler, uvicorn drops this package's operational INFO logs.
    # Mail bodies and credential links are never part of those logs.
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
        # Request bodies can contain story text, journals and credentials.
        max_request_body_size="never",
        traces_sample_rate=0.0,
        before_send=_scrub_error_event,
    )
    return True


def _scrub_error_event(event: dict, _hint: dict) -> dict:
    """Keep routing diagnostics while removing request-supplied private data."""
    request = event.get("request")
    if isinstance(request, dict):
        for field in ("data", "cookies", "headers", "query_string", "env"):
            request.pop(field, None)
        url = request.get("url")
        if isinstance(url, str):
            parts = urlsplit(url)
            request["url"] = urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))
    correlation = request_id()
    if correlation:
        event.setdefault("tags", {})["request_id"] = correlation
    return event
