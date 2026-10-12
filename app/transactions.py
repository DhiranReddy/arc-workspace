"""Small synchronous endpoint boundary for multi-record local mutations."""

from functools import wraps
from inspect import signature
from uuid import UUID

from fastapi import HTTPException


def atomic_write(repository):
    def decorate(endpoint):
        parameters = signature(endpoint)

        @wraps(endpoint)
        def mutate(*args, **kwargs):
            database = repository()

            def apply():
                bound = parameters.bind(*args, **kwargs)
                user = bound.arguments.get("user")
                if isinstance(user, dict) and "id" in user:
                    # The dependency ran before waiting for the transaction.
                    # Re-read under the lock: a concurrent password reset or
                    # account deletion must not be undone by a stale dict save.
                    fresh = database.get_user(UUID(user["id"]))
                    if not fresh or fresh.get("token_version", "1") != user.get(
                        "token_version", "1"
                    ):
                        raise HTTPException(401, "Invalid or expired token")
                    bound.arguments["user"] = fresh
                return endpoint(*bound.args, **bound.kwargs)

            return database.atomic(apply)

        return mutate

    return decorate
