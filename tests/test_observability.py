"""Knowing when the server is unwell: health that looks, logs a collector reads,
errors reported when there is somewhere to report them."""

import json
import logging
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app import observability
from app.config import settings
from app.main import app
from app.store import MongoStore


def test_health_says_what_runs_and_fails_when_the_database_is_gone() -> None:
    client = TestClient(app)
    assert client.get("/health").json() == {
        "status": "ok",
        "database": "memory",
        "version": "dev",
    }

    down = MagicMock(spec=MongoStore)
    down.client = MagicMock()
    down.client.admin.command.side_effect = TimeoutError
    with patch("app.main.store", down):
        response = client.get("/health")

    assert response.status_code == 503
    assert response.json()["status"] == "database unreachable"
    assert client.get("/health/live").json() == {"status": "ok", "version": "dev"}
    assert client.get("/health").headers["cache-control"] == "no-store"


def test_production_probes_do_not_disclose_release_or_database_details() -> None:
    client = TestClient(app)
    with patch.multiple(
        settings,
        environment="production",
        public_url="https://testserver",
        app_version="private-release-sha",
    ):
        ready = client.get("/health")
        live = client.get("/health/live")

    assert ready.json() == {"status": "ok"}
    assert live.json() == {"status": "ok"}
    assert "private-release-sha" not in ready.text + live.text
    assert "memory" not in ready.text
    assert live.headers["cache-control"] == "no-store"


def test_a_browser_error_is_logged_and_a_flood_is_not(caplog) -> None:
    client = TestClient(app)
    report = {
        "kind": "TypeError secret@example.com",
        "route": "/stories/12345678-1234-1234-1234-123456789012?token=must-not-appear",
        "message": "private story text must-not-appear",
    }

    with caplog.at_level(logging.ERROR):
        first = client.post("/client-errors", content=json.dumps(report))
    statuses = [client.post("/client-errors", content="oops").status_code for _ in range(25)]

    assert first.status_code == 204
    assert "Browser error category=TypeError_secret_example.com" in caplog.text
    assert "route=/stories/:id" in caplog.text
    assert "private story text" not in caplog.text
    assert "must-not-appear" not in caplog.text
    assert 429 in statuses


def test_browser_error_reports_have_a_streaming_size_limit() -> None:
    response = TestClient(app).post(
        "/client-errors", content=b"x" * 4097, headers={"content-type": "application/json"}
    )

    assert response.status_code == 413


def test_json_logs_are_one_object_a_line() -> None:
    record = logging.LogRecord("app.x", logging.WARNING, __file__, 1, "Half %s", ("done",), None)

    line = json.loads(observability.JsonLines().format(record))

    assert (line["level"], line["logger"], line["message"]) == ("warning", "app.x", "Half done")
    assert line["version"] == "dev"


def test_requests_are_correlated_without_logging_ids_or_query_strings(caplog) -> None:
    client = TestClient(app)
    with caplog.at_level(logging.INFO, logger="app.requests"):
        response = client.get("/health?secret=must-not-appear")

    record = next(record for record in caplog.records if record.name == "app.requests")
    assert record.request_id == response.headers["x-request-id"]
    assert (record.http_method, record.http_route, record.http_status) == ("GET", "/health", 200)
    assert record.duration_ms >= 0
    assert "secret" not in record.getMessage()

    line = json.loads(observability.JsonLines().format(record))
    assert line["request_id"] == response.headers["x-request-id"]
    assert line["http_route"] == "/health"


def test_errors_go_to_sentry_only_when_asked_and_without_personal_data() -> None:
    fake = SimpleNamespace(init=MagicMock())
    with patch.object(observability.settings, "sentry_dsn", ""):
        assert observability.start_error_reports() is False
    with (
        patch.object(observability.settings, "sentry_dsn", "https://k@sentry.example/1"),
        patch.dict(sys.modules, {"sentry_sdk": fake}),
    ):
        assert observability.start_error_reports() is True

    options = fake.init.call_args.kwargs
    assert options["send_default_pii"] is False and options["release"] == "dev"
    assert options["max_request_body_size"] == "never"


def test_sentry_events_drop_request_supplied_private_data() -> None:
    event = {
        "request": {
            "url": "https://arc.example/projects/route-template?token=secret#private",
            "data": {"story": "private"},
            "headers": {"authorization": "secret"},
            "cookies": {"session": "secret"},
            "query_string": "token=secret",
        }
    }
    cleaned = observability._scrub_error_event(event, {})

    assert cleaned["request"] == {"url": "https://arc.example/projects/route-template"}


def test_the_page_and_its_files_are_checked_for_changes_before_reuse() -> None:
    client = TestClient(app)
    css = client.get("/static/theme.css")
    again = client.get("/static/theme.css", headers={"If-None-Match": css.headers["etag"]})

    assert css.headers["cache-control"] == "no-cache"
    assert client.get("/").headers["cache-control"] == "no-cache"
    assert again.status_code == 304  # unchanged: nothing sent again


def test_public_landing_and_product_login_are_separate_entry_points() -> None:
    client = TestClient(app)
    landing = client.get("/")
    login = client.get("/login")

    assert "Know who should own it" in landing.text
    assert "Organization administration" in landing.text
    assert "Time entry and approvals" in landing.text
    assert 'href="/login"' in landing.text
    assert 'href="/download"' in landing.text
    assert "/static/product.js" not in landing.text
    assert "/static/product.js" in login.text


def test_desktop_download_page_and_platform_redirects(monkeypatch) -> None:
    client = TestClient(app)

    monkeypatch.setattr(
        "app.main.settings.desktop_macos_url", "https://downloads.example.com/Arc-macOS.dmg"
    )
    monkeypatch.setattr(
        "app.main.settings.desktop_windows_url",
        "https://downloads.example.com/Arc-Windows.exe",
    )

    page = client.get("/download")
    mac = client.get("/downloads/macos", follow_redirects=False)
    windows = client.get("/downloads/windows", follow_redirects=False)

    assert page.status_code == 200
    assert "Download .dmg" in page.text and "Download .exe" in page.text
    assert mac.status_code == 307 and mac.headers["location"].endswith("Arc-macOS.dmg")
    assert windows.status_code == 307 and windows.headers["location"].endswith("Arc-Windows.exe")


def test_unpublished_desktop_installers_fail_closed(monkeypatch) -> None:
    client = TestClient(app)
    monkeypatch.setattr("app.main.settings.desktop_macos_url", "")
    monkeypatch.setattr("app.main.settings.desktop_windows_url", "")

    availability = client.get("/downloads/availability")

    assert availability.json() == {"macos": False, "windows": False}
    assert client.get("/downloads/macos", follow_redirects=False).status_code == 503
    assert client.get("/downloads/windows", follow_redirects=False).status_code == 503
