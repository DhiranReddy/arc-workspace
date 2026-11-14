"""Storage quota accounting should return metadata, never stored payloads."""

from base64 import b64encode
from threading import RLock
from uuid import uuid4

from app.business_models import ExpenseReceipt
from app.models import Attachment
from app.store import MemoryStore, MongoStore


def test_memory_quota_counts_recorded_and_legacy_base64_sizes():
    store = MemoryStore()
    organization_id = uuid4()
    store.save_workspace_record(
        "expense_receipts",
        ExpenseReceipt(
            organization_id=organization_id,
            user_id=uuid4(),
            record_id=uuid4(),
            content_type="application/pdf",
            digest="legacy",
            data=b64encode(b"legacy payload").decode(),
        ),
    )
    recorded = ExpenseReceipt(
        organization_id=organization_id,
        user_id=uuid4(),
        record_id=uuid4(),
        content_type="application/pdf",
        digest="new",
        data=b64encode(b"payload").decode(),
        size_bytes=7,
    )
    store.save_workspace_record("expense_receipts", recorded)

    assert (
        store.sum_workspace_payload_bytes("expense_receipts", organization_id=organization_id) == 21
    )
    assert (
        store.sum_workspace_payload_bytes(
            "expense_receipts", organization_id=organization_id, exclude_id=recorded.id
        )
        == 14
    )


def test_memory_attachment_retry_and_quota_are_project_and_uploader_scoped():
    store = MemoryStore()
    project_id, uploader_id = uuid4(), uuid4()
    row = Attachment(
        project_id=project_id,
        uploaded_by=uploader_id,
        content_type="image/png",
        data=b64encode(b"pixels").decode(),
        size_bytes=6,
        digest="sha256",
    )
    store.add_attachment(row)

    encoded = b64encode(b"pixels").decode()
    assert (
        store.find_attachment_retry(project_id, uploader_id, "image/png", "sha256", encoded) == row
    )
    assert store.find_attachment_retry(project_id, uuid4(), "image/png", "sha256", encoded) is None
    assert store.sum_project_attachment_bytes(project_id) == 6


class _Collection:
    def __init__(self):
        self.pipeline = None

    def aggregate(self, pipeline, **kwargs):
        self.pipeline = pipeline
        return iter([{"_id": None, "total": 4.5}])


class _Database(dict):
    pass


def test_mongo_quota_uses_server_aggregation_and_never_fetches_payload_documents():
    store = MongoStore.__new__(MongoStore)
    store._issue_lock = RLock()
    collection = _Collection()
    store.database = _Database(expense_receipts=collection)
    store._session_options = lambda: {}

    assert (
        store.sum_workspace_payload_bytes(
            "expense_receipts", organization_id=uuid4(), exclude_id=uuid4()
        )
        == 5
    )
    assert collection.pipeline[0]["$match"]["id"]["$ne"]
    assert "$group" in collection.pipeline[1]
    assert "$strLenBytes" in str(collection.pipeline)
