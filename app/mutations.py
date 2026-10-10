"""Idempotency scoped to the member, project, operation, and exact request."""

import hashlib
import json
from uuid import UUID

from fastapi import HTTPException

from .store import store


def fingerprint(scope: str, body: dict | list) -> str:
    encoded = json.dumps({"scope": scope, "body": body}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode()).hexdigest()


def replay(operation_id: UUID, project_id: UUID, user: dict, kind: str, request_hash: str):
    receipt = replay_receipt(operation_id, project_id, user, kind, request_hash)
    return receipt.issues if receipt is not None else None


def replay_receipt(operation_id: UUID, project_id: UUID, user: dict, kind: str, request_hash: str):
    receipt = store.get_mutation(operation_id)
    if receipt is None:
        return None
    if (
        receipt.project_id != project_id
        or receipt.actor_id != UUID(user["id"])
        or receipt.kind != kind
        or receipt.fingerprint != request_hash
    ):
        raise HTTPException(
            status_code=409,
            detail=("This request was already used for a different change. Start a new review."),
        )
    return receipt
