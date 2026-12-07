"""Test environment. Runs before app.config is imported, so the top must stay import-light."""

import os

# A real secret is required at boot; tests do not need a secure one.
os.environ.setdefault("AUTH_SECRET", "test-secret-that-is-long-enough-for-validation")
# Never let a developer's .env point the suite at a real database.
os.environ["MONGODB_URL"] = ""
os.environ["DATABASE_URL"] = ""
# Nothing in the suite should be posting to Slack or emailing on a timer.
os.environ["SCHEDULER_ENABLED"] = "false"
os.environ["SMTP_HOST"] = ""
# No test may reach a real model -- not NVIDIA or Anthropic, and not a local one
# a developer has configured in their .env. Model behavior is stubbed; anything
# that actually generated would be slow and would answer differently each run.
os.environ["MODEL_PROVIDER"] = "anthropic"
os.environ["ANTHROPIC_API_KEY"] = ""
os.environ["NVIDIA_API_KEY"] = ""

import pytest  # noqa: E402

from app import model, ratelimit  # noqa: E402
from app.store import store  # noqa: E402


@pytest.fixture(autouse=True)
def reset_store() -> None:
    """The store is a module-level singleton, so state leaks between tests without this.

    Every collection is cleared, rather than the subset each test file happened to
    remember, which is what made the suite order-dependent.
    """
    ratelimit.reset()
    model.reset_scope_limits()
    # Unit tests that exercise the model transport directly opt into the
    # synthetic model context. Product routes still establish their actual
    # project policy through require_project_member.
    model.allow(True)
    for collection in vars(store).values():
        if isinstance(collection, dict):
            collection.clear()
