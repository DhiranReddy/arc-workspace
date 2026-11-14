import struct

import pytest
from fastapi import HTTPException

from app import receipts


@pytest.mark.parametrize(
    "reply,status",
    [
        (b"stream: OK\0", 200),
        (b"stream: test FOUND\0", 422),
        (b"ERROR\0", 503),
        (b"stream: OK-but-not-confirmed\0", 503),
    ],
)
def test_receipt_scanner_protocol_and_fail_closed(monkeypatch, reply, status):
    monkeypatch.setattr(receipts.settings, "receipt_scan_host", "scanner.test")
    frames = []

    class Connection:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def sendall(self, frame):
            frames.append(frame)

        def recv(self, limit):
            return reply

    monkeypatch.setattr(receipts.socket, "create_connection", lambda *args, **kwargs: Connection())
    if status == 200:
        assert receipts.scan_receipt(b"%PDF-test") == "clean"
    else:
        with pytest.raises(HTTPException) as caught:
            receipts.scan_receipt(b"%PDF-test")
        assert caught.value.status_code == status
    assert frames == [b"zINSTREAM\0", struct.pack("!I", 9) + b"%PDF-test", b"\0\0\0\0"]


def test_required_scanner_missing_and_unavailable_do_not_save(monkeypatch):
    monkeypatch.setattr(receipts.settings, "receipt_scan_host", "")
    monkeypatch.setattr(receipts.settings, "receipt_scan_required", False)
    assert receipts.scan_receipt(b"test") == "not_scanned"
    monkeypatch.setattr(receipts.settings, "receipt_scan_required", True)
    with pytest.raises(HTTPException) as caught:
        receipts.scan_receipt(b"test")
    assert caught.value.status_code == 503
    monkeypatch.setattr(receipts.settings, "receipt_scan_host", "scanner.test")

    def fail(*args, **kwargs):
        raise OSError("offline")

    monkeypatch.setattr(receipts.socket, "create_connection", fail)
    with pytest.raises(HTTPException) as caught:
        receipts.scan_receipt(b"test")
    assert caught.value.status_code == 503


def test_oversized_scanner_response_fails_closed(monkeypatch):
    monkeypatch.setattr(receipts.settings, "receipt_scan_host", "scanner.test")

    class Connection:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def sendall(self, frame):
            pass

        def recv(self, limit):
            assert limit <= receipts.MAX_RESPONSE_BYTES
            return b"x" * limit

    monkeypatch.setattr(receipts.socket, "create_connection", lambda *args, **kwargs: Connection())
    with pytest.raises(HTTPException) as caught:
        receipts.scan_receipt(b"test")
    assert caught.value.status_code == 503
