"""Knowing when the server is unwell: logs a collector can read, errors sent to
Sentry when there is somewhere to send them, and a health check that looks."""

import json
import logging
import re
import traceback
from datetime import UTC, datetime
from urllib.parse import urlsplit, urlunsplit

from .audit_context import request_id
from .config import settings

logger = logging.getLogger(__name__)


def _safe_exception(exc_info) -> dict | None:
    """Keep code locations for debugging without logging provider/user text."""
    if not exc_info or not exc_info[0]:
        return None
    frames = traceback.extract_tb(exc_info[2]) if exc_info[2] else []
    return {
        "type": exc_info[0].__name__,
        "frames": [
            {
                "file": frame.filename.rsplit("/", 1)[-1],
                "function": frame.name,
                "line": frame.lineno,
            }
            for frame in frames[-12:]
        ],
    }


class SafeFormatter(logging.Formatter):
    """Plain-text logger formatter which does not append exception messages."""

    def formatException(self, exc_info) -> str:
        summary = _safe_exception(exc_info)
        return summary["type"] if summary else "Unhandled exception"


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
            entry["error"] = _safe_exception(record.exc_info)
        return json.dumps(entry)


def start_logging() -> None:
    # Without a root handler, uvicorn drops this package's operational INFO logs.
    # Mail bodies and credential links are never part of those logs.
    handler = logging.StreamHandler()
    handler.setFormatter(
        JsonLines()
        if settings.log_format == "json"
        else SafeFormatter("%(levelname)s:     %(name)s - %(message)s")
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
        # Without this the SDK labels every event "production", local runs too.
        environment=settings.environment,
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
    # SDK captured messages/breadcrumbs/extras commonly include exception text,
    # provider replies or application values. Keep event structure and exception
    # types, but do not send those payloads to an external telemetry account.
    for field in ("message", "logentry", "breadcrumbs", "extra", "user", "contexts"):
        event.pop(field, None)
    tags = event.get("tags")
    if isinstance(tags, dict):
        request_tag = tags.get("request_id")
        event["tags"] = {"request_id": request_tag} if request_tag else {}
    exception = event.get("exception")
    if isinstance(exception, dict):
        for value in exception.get("values", []):
            if not isinstance(value, dict):
                continue
            value["value"] = "Unhandled exception"
            stack = value.get("stacktrace")
            if isinstance(stack, dict):
                for frame in stack.get("frames", []):
                    if isinstance(frame, dict):
                        frame.pop("vars", None)
                        frame.pop("pre_context", None)
                        frame.pop("context_line", None)
                        frame.pop("post_context", None)
    request = event.get("request")
    if isinstance(request, dict):
        for field in ("data", "cookies", "headers", "query_string", "env"):
            request.pop(field, None)
        url = request.get("url")
        if isinstance(url, str):
            parts = urlsplit(url)
            host = parts.hostname or ""
            try:
                port = parts.port
            except ValueError:
                port = None
            if ":" in host and not host.startswith("["):
                host = f"[{host}]"
            if port:
                host = f"{host}:{port}"
            path = re.sub(r"(?<=/)[A-Za-z0-9_-]{24,}(?=/|\.|$)", ":redacted", parts.path)
            request["url"] = urlunsplit((parts.scheme, host, path, "", ""))
    transaction = event.get("transaction")
    if isinstance(transaction, str):
        transaction = transaction.split("?", 1)[0]
        event["transaction"] = re.sub(
            r"(?<=/)[A-Za-z0-9_-]{24,}(?=/|\.|$)", ":redacted", transaction
        )
    correlation = request_id()
    if correlation:
        event.setdefault("tags", {})["request_id"] = correlation
    return event
