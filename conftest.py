"""Test environment. Runs before app.config is imported, so it must stay import-light."""

import os

# A real secret is required at boot; tests do not need a secure one.
os.environ.setdefault("AUTH_SECRET", "test-secret-that-is-long-enough-for-validation")
# Never let a developer's .env point the suite at a real database.
os.environ["MONGODB_URL"] = ""
