"""The supported entry point must not silently change the deployment topology."""

from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app import serve


@pytest.fixture
def server(monkeypatch):
    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)
    monkeypatch.delenv("PORT", raising=False)
    monkeypatch.setattr(
        serve,
        "settings",
        SimpleNamespace(
            environment="production", forwarded_allow_ips="10.0.0.10", web_concurrency=1
        ),
    )
    run = Mock()
    monkeypatch.setattr(serve.uvicorn, "run", run)
    return run


def test_production_starts_one_worker_with_configured_proxy_trust(server):
    serve.main(["--host", "0.0.0.0", "--port", "8001"])
    server.assert_called_once_with(
        "app.main:app",
        host="0.0.0.0",
        port=8001,
        workers=1,
        reload=False,
        forwarded_allow_ips="10.0.0.10",
    )


@pytest.mark.parametrize("arguments", [["--workers", "2"], ["--reload"]])
def test_production_rejects_unsupported_process_modes(server, arguments):
    with pytest.raises(SystemExit) as error:
        serve.main(arguments)
    assert error.value.code == 2
    server.assert_not_called()


def test_platform_worker_setting_cannot_silently_enable_multiple_workers(server, monkeypatch):
    monkeypatch.setenv("WEB_CONCURRENCY", "4")
    with pytest.raises(SystemExit):
        serve.main([])
    server.assert_not_called()


@pytest.mark.parametrize("value", ["0", "-1", "not-a-number"])
def test_invalid_worker_environment_is_rejected(server, monkeypatch, value):
    monkeypatch.setenv("WEB_CONCURRENCY", value)
    with pytest.raises(SystemExit):
        serve.main([])
    server.assert_not_called()


def test_platform_port_is_used(server, monkeypatch):
    monkeypatch.setenv("PORT", "9000")
    serve.main([])
    assert server.call_args.kwargs["port"] == 9000


def test_worker_setting_loaded_from_dotenv_is_respected(server, monkeypatch):
    monkeypatch.setattr(serve.settings, "web_concurrency", 3)
    with pytest.raises(SystemExit):
        serve.main([])
    server.assert_not_called()


@pytest.mark.parametrize("value", ["0", "65536", "invalid"])
def test_invalid_port_is_rejected(server, value):
    with pytest.raises(SystemExit):
        serve.main(["--port", value])
    server.assert_not_called()


def test_development_reload_is_available(server, monkeypatch):
    monkeypatch.setattr(serve.settings, "environment", "development")
    serve.main(["--reload"])
    assert server.call_args.kwargs["reload"] is True


def test_reload_never_silently_ignores_multiple_workers(server, monkeypatch):
    monkeypatch.setattr(serve.settings, "environment", "development")
    with pytest.raises(SystemExit):
        serve.main(["--reload", "--workers", "2"])
    server.assert_not_called()
