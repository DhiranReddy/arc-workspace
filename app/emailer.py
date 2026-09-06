import logging
import smtplib
from email.message import EmailMessage

from .config import settings

logger = logging.getLogger(__name__)


def _deliver(email: str, subject: str, body: str) -> None:
    if not settings.smtp_host:
        logger.info("Email for %s -- %s\n%s", email, subject, body)
        return
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = settings.email_from
    message["To"] = email
    message.set_content(body)
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as server:
        server.starttls()
        if settings.smtp_username and settings.smtp_password:
            server.login(settings.smtp_username, settings.smtp_password)
        server.send_message(message)


def send_password_reset(email: str, name: str, reset_path: str) -> None:
    _deliver(
        email,
        "Reset your AI Auto Scrum password",
        f"Hello {name},\n\n"
        f"Open this link to choose a new password:\n{reset_path}\n\n"
        f"It stops working in an hour, and as soon as it is used.\n"
        f"If you did not ask for this, ignore it -- nothing has changed.\n",
    )


def send_invitation(email: str, project_name: str, acceptance_path: str) -> None:
    subject = f"You have been invited to {project_name} on AI Auto Scrum"
    body = (
        f"You have been invited to join {project_name} on AI Auto Scrum.\n\n"
        f"Sign in, then open this acceptance path: {acceptance_path}\n"
    )
    _deliver(email, subject, body)
