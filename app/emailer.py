import logging
import smtplib
from email.message import EmailMessage

from .config import settings

logger = logging.getLogger(__name__)


def send_invitation(email: str, project_name: str, acceptance_path: str) -> None:
    subject = f"You have been invited to {project_name} on AI Auto Scrum"
    body = (
        f"You have been invited to join {project_name} on AI Auto Scrum.\n\n"
        f"Sign in, then open this acceptance path: {acceptance_path}\n"
    )
    if not settings.smtp_host:
        logger.info("Invitation email for %s: %s", email, body)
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
