"""Email transports use secure, bounded provider requests."""

import json
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError

import pytest

from app import emailer
from app.config import settings


def smtp_client():
    server = MagicMock()
    client = MagicMock()
    client.return_value.__enter__.return_value = server
    return client, server


def test_email_links_use_the_separate_frontend_origin(monkeypatch) -> None:
    monkeypatch.setattr(settings, "public_url", "https://api.arc.example.com")
    monkeypatch.setattr(settings, "frontend_url", "https://arc.example.com")

    assert emailer._link("/reset-password?token=private") == (
        "https://arc.example.com/reset-password?token=private"
    )


def test_starttls_uses_a_verified_context_and_sanitizes_subject_headers(monkeypatch) -> None:
    client, server = smtp_client()
    context = object()
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_port", 587)
    monkeypatch.setattr(settings, "smtp_security", "starttls")
    monkeypatch.setattr(settings, "smtp_username", "arc")
    monkeypatch.setattr(settings, "smtp_password", "secret")

    with patch("app.emailer.ssl.create_default_context", return_value=context), patch(
        "app.emailer.smtplib.SMTP", client
    ):
        emailer._deliver("person@example.com", "Project\r\nBcc: injected", "Hello")

    client.assert_called_once_with("smtp.example.com", 587, timeout=10)
    server.starttls.assert_called_once_with(context=context)
    server.login.assert_called_once_with("arc", "secret")
    message = server.send_message.call_args.args[0]
    assert "\n" not in message["Subject"] and message["Subject"] == "Project Bcc: injected"


def test_implicit_tls_never_attempts_starttls(monkeypatch) -> None:
    client, server = smtp_client()
    context = object()
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_port", 465)
    monkeypatch.setattr(settings, "smtp_security", "ssl")
    monkeypatch.setattr(settings, "smtp_username", None)
    monkeypatch.setattr(settings, "smtp_password", None)

    with patch("app.emailer.ssl.create_default_context", return_value=context), patch(
        "app.emailer.smtplib.SMTP_SSL", client
    ):
        emailer._deliver("person@example.com", "Hello", "Body")

    client.assert_called_once_with("smtp.example.com", 465, timeout=10, context=context)
    server.starttls.assert_not_called()
    server.login.assert_not_called()


def test_resend_sends_plain_text_with_bearer_auth(monkeypatch) -> None:
    monkeypatch.setattr(settings, "email_provider", "resend")
    monkeypatch.setattr(settings, "resend_api_key", " re_test_secret ")
    monkeypatch.setattr(settings, "email_from", "Arc <mail@verified.example>")
    response = MagicMock()
    response.__enter__.return_value.status = 202

    with patch("app.emailer.urlopen", return_value=response) as send:
        emailer._deliver("person@example.com", "Project\r\nBcc: injected", "Hello")

    request = send.call_args.args[0]
    assert request.full_url == "https://api.resend.com/emails"
    assert request.get_method() == "POST"
    assert request.get_header("Authorization") == "Bearer re_test_secret"
    assert request.get_header("Content-type") == "application/json"
    # urllib's default agent is refused at Resend's edge before the key is read.
    assert request.get_header("User-agent") == "Arc/1.0"
    assert json.loads(request.data) == {
        "from": "Arc <mail@verified.example>",
        "to": ["person@example.com"],
        "subject": "Project Bcc: injected",
        "text": "Hello",
    }
    send.assert_called_once_with(request, timeout=10)


def test_resend_requires_its_key_even_if_smtp_is_configured(monkeypatch, caplog) -> None:
    monkeypatch.setattr(settings, "email_provider", "resend")
    monkeypatch.setattr(settings, "resend_api_key", None)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")

    assert not emailer.delivers()
    with patch("app.emailer.urlopen") as send:
        emailer._deliver("person@example.com", "Hello", "Private body")

    send.assert_not_called()
    assert "resend provider is not configured" in caplog.text


def test_resend_http_errors_surface_without_exposing_api_key(monkeypatch) -> None:
    api_key = "re_test_secret"
    monkeypatch.setattr(settings, "email_provider", "resend")
    monkeypatch.setattr(settings, "resend_api_key", api_key)
    failure = HTTPError(emailer.RESEND_API_URL, 401, "Unauthorized", {}, None)

    with patch("app.emailer.urlopen", side_effect=failure):
        with pytest.raises(RuntimeError, match="HTTP 401") as error:
            emailer._deliver("person@example.com", "Hello", "Body")

    assert api_key not in str(error.value)
