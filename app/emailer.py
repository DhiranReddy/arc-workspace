import json
import logging
import smtplib
import ssl
from email.message import EmailMessage
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .config import settings

logger = logging.getLogger(__name__)
RESEND_API_URL = "https://api.resend.com/emails"


def delivers() -> bool:
    """Whether a configured provider can deliver mail. Never logs message content."""
    if settings.email_provider == "resend":
        return bool(settings.resend_api_key and settings.resend_api_key.strip())
    return bool(settings.smtp_host)


def _deliver(email: str, subject: str, body: str) -> None:
    if not delivers():
        # Reset/verification links are bearer credentials. Work messages can
        # contain private text. Neither belongs in application logs.
        logger.info("Email not sent: %s provider is not configured", settings.email_provider)
        return
    if settings.email_provider == "resend":
        _deliver_resend(email, subject, body)
        return

    message = EmailMessage()
    message["Subject"] = _header(subject)
    message["From"] = settings.email_from
    message["To"] = email
    message.set_content(body)
    context = ssl.create_default_context()
    client = smtplib.SMTP_SSL if settings.smtp_security == "ssl" else smtplib.SMTP
    options = {"timeout": 10, "context": context} if client is smtplib.SMTP_SSL else {"timeout": 10}
    with client(settings.smtp_host, settings.smtp_port, **options) as server:
        if settings.smtp_security == "starttls":
            server.starttls(context=context)
        if settings.smtp_username and settings.smtp_password:
            server.login(settings.smtp_username, settings.smtp_password)
        server.send_message(message)


def _deliver_resend(email: str, subject: str, body: str) -> None:
    api_key = (settings.resend_api_key or "").strip()
    if not api_key:
        raise RuntimeError("RESEND_API_KEY is required when EMAIL_PROVIDER=resend")
    request = Request(
        RESEND_API_URL,
        data=json.dumps(
            {
                "from": settings.email_from,
                "to": [email],
                "subject": _header(subject),
                "text": body,
            }
        ).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            # Resend's edge refuses urllib's default agent with a 403 (code 1010).
            "User-Agent": "Arc/1.0",
        },
        method="POST",
    )
    try:
        with urlopen(request, timeout=10) as response:
            if not 200 <= response.status < 300:
                raise RuntimeError(f"Resend rejected an email with HTTP {response.status}")
    except HTTPError as error:
        error.close()
        raise RuntimeError(f"Resend rejected an email with HTTP {error.code}") from None
    except (TimeoutError, URLError) as error:
        raise RuntimeError("Resend email request failed") from error


def _header(value: str) -> str:
    """One bounded header line, even when a project or person supplied the text."""
    return " ".join(value.replace("\r", " ").replace("\n", " ").split())[:300]


def send_password_reset(email: str, name: str, reset_path: str) -> None:
    _deliver(
        email,
        "Reset your Arc password",
        f"Hello {name},\n\n"
        f"Open this link to choose a new password:\n{_link(reset_path)}\n\n"
        f"It stops working in an hour, and as soon as it is used.\n"
        f"If you did not ask for this, ignore it -- nothing has changed.\n",
    )


def send_invitation(email: str, project_name: str, acceptance_path: str) -> None:
    subject = f"You have been invited to {project_name} on Arc"
    body = (
        f"You have been invited to join {project_name} on Arc.\n\n"
        f"Open this link to join, signing in or creating an account as you go:\n"
        f"{_link(acceptance_path)}\n"
    )
    _deliver(email, subject, body)


def _link(path: str) -> str:
    origin = settings.frontend_url or settings.public_url
    return f"{origin.rstrip('/')}{path}" if origin else path


def send_verification(email: str, name: str, verify_path: str) -> None:
    _deliver(
        email,
        "Confirm your email for Arc",
        f"Hello {name},\n\n"
        f"Open this link to confirm this address is yours:\n{_link(verify_path)}\n\n"
        f"Until you do, Arc will not email you about work or reminders.\n"
        f"It stops working in three days. If you did not sign up, ignore it.\n",
    )


def send_comment(
    email: str, name: str, author: str, story: str, text: str, why: str, story_path: str
) -> None:
    said = text if len(text) <= 600 else text[:600].rstrip() + "…"
    _deliver(
        email,
        f"{author} on {story}",
        f"Hello {name},\n\n{author} {why} on {story}:\n\n{said}\n\n"
        f"Reply on the story: {_link(story_path)}\n\n"
        f"Turn these emails off from your account menu.\n",
    )


def send_assignment(email: str, name: str, project: str, sprint: str, titles: list[str]) -> None:
    listed = "\n".join(f"  - {title}" for title in titles)
    count = f"{len(titles)} {'story' if len(titles) == 1 else 'stories'}"
    _deliver(
        email,
        f"{count} for you in {sprint}",
        f"Hello {name},\n\n{count} in {project} ({sprint}) now "
        f"{'has' if len(titles) == 1 else 'have'} your name on:\n{listed}\n\n"
        f"See the board: {_link('/')}\n\n"
        f"Turn these emails off from your account menu.\n",
    )


def send_digest(email: str, name: str, subject: str, sections: list[str]) -> None:
    _deliver(
        email,
        subject,
        f"Hello {name},\n\n" + "\n\n".join(sections) + f"\n\nOpen the workspace: {_link('/')}\n\n"
        "Change how often this comes, or stop it, from your account menu.\n",
    )


def send_journal_reminder(email: str, name: str, project: str) -> None:
    _deliver(
        email,
        "What did you get done today?",
        f"Hello {name},\n\nNothing is in your {project} journal for today yet. "
        f"A line per thing is enough, and it is what your next review is written from.\n\n"
        f"Write it up: {_link('/')}\n\n"
        f"Turn these emails off from your account menu.\n",
    )
