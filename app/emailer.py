import json
import logging
import smtplib
import ssl
from email.message import EmailMessage
from html import escape
from pathlib import Path
from string import Template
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


def _deliver(email: str, subject: str, body: str, html: str | None = None) -> None:
    if not delivers():
        # Reset/verification links are bearer credentials. Work messages can
        # contain private text. Neither belongs in application logs.
        logger.info("Email not sent: %s provider is not configured", settings.email_provider)
        return
    if settings.email_provider == "resend":
        _deliver_resend(email, subject, body, html)
        return

    message = EmailMessage()
    message["Subject"] = _header(subject)
    message["From"] = settings.email_from
    message["To"] = email
    message.set_content(body)
    if html:
        message.add_alternative(html, subtype="html")
    context = ssl.create_default_context()
    client = smtplib.SMTP_SSL if settings.smtp_security == "ssl" else smtplib.SMTP
    options = {"timeout": 10, "context": context} if client is smtplib.SMTP_SSL else {"timeout": 10}
    with client(settings.smtp_host, settings.smtp_port, **options) as server:
        if settings.smtp_security == "starttls":
            server.starttls(context=context)
        if settings.smtp_username and settings.smtp_password:
            server.login(settings.smtp_username, settings.smtp_password)
        server.send_message(message)


def _deliver_resend(email: str, subject: str, body: str, html: str | None = None) -> None:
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
                **({"html": html} if html else {}),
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


LAYOUT = Template((Path(__file__).parent / "email.html").read_text(encoding="utf-8"))
TEXT_STYLE = "font-size:15px;line-height:1.6;color:#172a23"
QUOTE_STYLE = "margin:0 0 16px;padding:14px 16px;background:#edf5d7;border-left:3px solid #145c46"
MARK_STYLE = (
    "display:inline-block;vertical-align:middle;border:0;border-radius:8px;margin-right:10px"
)


def _compose(
    greeting: str,
    lines: list[str],
    action: tuple[str, str],
    note: str,
    *,
    quote: str = "",
    items: list[str] | None = None,
) -> tuple[str, str]:
    """One message as plain text and as branded HTML, from the same parts.

    Every part may hold text someone typed, so the HTML escapes all of it.
    """
    label, url = action
    text_parts = [greeting, *lines]
    if quote:
        text_parts.append(quote)
    if items:
        text_parts.append("\n".join(f"  - {item}" for item in items))
    text = "\n\n".join([*text_parts, f"{label}: {url}", note]) + "\n"

    def shown(value: str) -> str:
        return escape(value).replace("\n", "<br>")

    blocks = [f'<p style="margin:0 0 16px;font-weight:600;{TEXT_STYLE}">{shown(greeting)}</p>']
    blocks += [f'<p style="margin:0 0 16px;{TEXT_STYLE}">{shown(line)}</p>' for line in lines]
    if quote:
        blocks.append(
            f'<div style="{QUOTE_STYLE};border-radius:10px;{TEXT_STYLE}">{shown(quote)}</div>'
        )
    if items:
        listed = "".join(f'<li style="margin:0 0 6px">{escape(item)}</li>' for item in items)
        blocks.append(f'<ul style="margin:0 0 16px;padding-left:20px;{TEXT_STYLE}">{listed}</ul>')
    origin = (settings.frontend_url or settings.public_url).rstrip("/")
    mark = (
        f'<img src="{escape(origin)}/static/icons/icon-192.png" width="28" height="28" alt="" '
        f'style="{MARK_STYLE}">'
        if origin
        else ""
    )
    html = LAYOUT.substitute(
        preheader=escape(lines[0] if lines else greeting),
        mark=mark,
        blocks="\n".join(blocks),
        href=escape(url),
        label=escape(label),
        url=escape(url),
        note=escape(note),
    )
    return text, html


def send_password_reset(email: str, name: str, reset_path: str) -> None:
    _deliver(
        email,
        "Reset your Arc password",
        *_compose(
            f"Hello {name},",
            ["Use the button below to choose a new password for your Arc account."],
            ("Choose a new password", _link(reset_path)),
            "This link stops working in an hour, and as soon as it is used. "
            "If you did not ask for this, ignore it: nothing has changed.",
        ),
    )


def send_invitation(email: str, project_name: str, acceptance_path: str) -> None:
    _deliver(
        email,
        f"You have been invited to {project_name} on Arc",
        *_compose(
            "Hello,",
            [
                f"You have been invited to join {project_name} on Arc, where the team "
                "plans sprints, keeps a work journal and sees who has room for what."
            ],
            ("Accept the invitation", _link(acceptance_path)),
            "Sign in or create an account as you go. If you were not expecting this, "
            "you can ignore it.",
        ),
    )


def _link(path: str) -> str:
    origin = settings.frontend_url or settings.public_url
    return f"{origin.rstrip('/')}{path}" if origin else path


def send_verification(email: str, name: str, verify_path: str) -> None:
    _deliver(
        email,
        "Confirm your email for Arc",
        *_compose(
            f"Hello {name},",
            [
                "Confirm this address is yours. Until you do, Arc will not email you "
                "about work or reminders."
            ],
            ("Confirm my email", _link(verify_path)),
            "This link stops working in three days. If you did not sign up, ignore it.",
        ),
    )


def send_comment(
    email: str, name: str, author: str, story: str, text: str, why: str, story_path: str
) -> None:
    said = text if len(text) <= 600 else text[:600].rstrip() + "…"
    _deliver(
        email,
        f"{author} on {story}",
        *_compose(
            f"Hello {name},",
            [f"{author} {why} on {story}:"],
            ("Reply on the story", _link(story_path)),
            "Turn these emails off from your account menu.",
            quote=said,
        ),
    )


def send_assignment(email: str, name: str, project: str, sprint: str, titles: list[str]) -> None:
    count = f"{len(titles)} {'story' if len(titles) == 1 else 'stories'}"
    _deliver(
        email,
        f"{count} for you in {sprint}",
        *_compose(
            f"Hello {name},",
            [
                f"{count} in {project} ({sprint}) now "
                f"{'has' if len(titles) == 1 else 'have'} your name on:"
            ],
            ("See the board", _link("/")),
            "Turn these emails off from your account menu.",
            items=titles,
        ),
    )


def send_digest(email: str, name: str, subject: str, sections: list[str]) -> None:
    _deliver(
        email,
        subject,
        *_compose(
            f"Hello {name},",
            sections,
            ("Open the workspace", _link("/")),
            "Change how often this comes, or stop it, from your account menu.",
        ),
    )


def send_journal_reminder(email: str, name: str, project: str) -> None:
    _deliver(
        email,
        "What did you get done today?",
        *_compose(
            f"Hello {name},",
            [
                f"Nothing is in your {project} journal for today yet. A line per thing "
                "is enough, and it is what your next review is written from."
            ],
            ("Write it up", _link("/")),
            "Turn these emails off from your account menu.",
        ),
    )


def send_action_reminder(email: str, unread: int, url: str) -> None:
    _deliver(
        email,
        "Your Arc action inbox",
        *_compose(
            "Hello,",
            [f"You have {unread} unseen updates in Arc."],
            ("Open your workspace", url),
            "Turn reminders off in Your rhythm. Private content stays inside Arc.",
        ),
    )
