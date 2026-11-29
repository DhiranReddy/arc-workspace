"""SMTP transport is encrypted in either provider-supported mode."""

from unittest.mock import MagicMock, patch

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
