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


def test_messages_carry_a_branded_html_version_that_escapes_what_people_typed(monkeypatch) -> None:
    monkeypatch.setattr(settings, "frontend_url", "https://arc.example")
    sent = []
    with patch("app.emailer._deliver", side_effect=lambda *args: sent.append(args)):
        emailer.send_comment(
            "grace@example.com",
            "Grace",
            "Ada",
            "<b>Payments</b>",
            '<script>alert("hi")</script>',
            "replied",
            "/stories/1",
        )

    [(_, subject, text, html)] = sent
    assert subject == "Ada on <b>Payments</b>"
    assert "Reply on the story: https://arc.example/stories/1" in text
    assert '<script>alert("hi")</script>' in text
    assert "<script>" not in html and "&lt;script&gt;" in html
    assert "&lt;b&gt;Payments&lt;/b&gt;" in html
    assert 'href="https://arc.example/stories/1"' in html
    assert "https://arc.example/static/icons/icon-192.png" in html
    assert "#133c2f" in html and "#145c46" in html


def test_resend_receives_the_html_version_beside_the_text(monkeypatch) -> None:
    monkeypatch.setattr(settings, "email_provider", "resend")
    monkeypatch.setattr(settings, "resend_api_key", "re_test_secret")
    response = MagicMock()
    response.__enter__.return_value.status = 200

    with patch("app.emailer.urlopen", return_value=response) as send:
        emailer.send_invitation("person@example.com", "Atlas", "/invitations/1/accept")

    payload = json.loads(send.call_args.args[0].data)
    assert "/invitations/1/accept" in payload["text"]
    assert payload["html"].startswith("<!doctype html>")
    assert "Accept the invitation" in payload["html"]
