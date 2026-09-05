import pytest
from pydantic import ValidationError

from app.config import PLACEHOLDER_SECRET, Settings


def test_placeholder_secret_is_rejected() -> None:
    with pytest.raises(ValidationError, match="placeholder"):
        Settings(auth_secret=PLACEHOLDER_SECRET)


def test_short_secret_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings(auth_secret="too-short")


def test_real_secret_is_accepted() -> None:
    assert Settings(auth_secret="a" * 32).auth_secret == "a" * 32
