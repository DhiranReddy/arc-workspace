import pytest
from pydantic import ValidationError

from app.config import PLACEHOLDER_SECRET, Settings, load_settings


def test_placeholder_secret_is_rejected() -> None:
    with pytest.raises(ValidationError, match="placeholder"):
        Settings(auth_secret=PLACEHOLDER_SECRET)


def test_short_secret_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings(auth_secret="too-short")


def test_real_secret_is_accepted() -> None:
    assert Settings(auth_secret="a" * 32).auth_secret == "a" * 32


def test_split_frontend_origins_are_exact_and_include_the_primary_site() -> None:
    config = Settings(
        _env_file=None,
        auth_secret="a" * 32,
        frontend_url="https://arc.example.com/",
        cors_origins="https://preview.example.com,http://localhost:3000",
    )

    assert config.frontend_url == "https://arc.example.com"
    assert config.allowed_cors_origins == [
        "https://arc.example.com",
        "https://preview.example.com",
        "http://localhost:3000",
    ]


def test_cors_origins_reject_wildcards_and_nonlocal_http() -> None:
    with pytest.raises(ValidationError, match="credential-free HTTPS origin"):
        Settings(_env_file=None, auth_secret="a" * 32, cors_origins="*")
    with pytest.raises(ValidationError, match="credential-free HTTPS origin"):
        Settings(_env_file=None, auth_secret="a" * 32, cors_origins="http://example.com")


def test_origins_normalize_default_ports_and_internationalized_hostnames() -> None:
    config = Settings(
        _env_file=None,
        auth_secret="a" * 32,
        frontend_url="https://bücher.example:443",
        cors_origins="http://localhost:80",
    )

    assert config.frontend_url == "https://xn--bcher-kva.example"
    assert config.allowed_cors_origins == [
        "https://xn--bcher-kva.example",
        "http://localhost",
    ]


def test_global_settings_error_names_fields_without_echoing_secret(monkeypatch) -> None:
    secret = "short-private-value"
    monkeypatch.setenv("AUTH_SECRET", secret)
    with pytest.raises(RuntimeError, match="auth_secret") as caught:
        load_settings()
    assert secret not in str(caught.value)
