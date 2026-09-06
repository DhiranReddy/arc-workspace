"""Test environment. Runs before app.config is imported, so the top must stay import-light."""

import os

# A real secret is required at boot; tests do not need a secure one.
os.environ.setdefault("AUTH_SECRET", "test-secret-that-is-long-enough-for-validation")
# Never let a developer's .env point the suite at a real database.
os.environ["MONGODB_URL"] = ""

import pytest  # noqa: E402

from app import ratelimit  # noqa: E402
from app.store import store  # noqa: E402


@pytest.fixture(autouse=True)
def reset_store() -> None:
    """The store is a module-level singleton, so state leaks between tests without this.

    Every collection is cleared, rather than the subset each test file happened to
    remember, which is what made the suite order-dependent.
    """
    ratelimit.reset()
    for collection in vars(store).values():
        if isinstance(collection, dict):
            collection.clear()
