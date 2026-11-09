"""Bounded ClamAV INSTREAM client. Optional locally; fail-closed when configured."""

import socket
import struct

from fastapi import HTTPException

from .config import settings

MAX_RESPONSE_BYTES = 1024


def scan_receipt(data):
    if not settings.receipt_scan_host:
        if settings.receipt_scan_required:
            raise HTTPException(503, "Receipt scanning is required but unavailable")
        return "not_scanned"
    try:
        with socket.create_connection(
            (settings.receipt_scan_host, settings.receipt_scan_port), timeout=5
        ) as connection:
            connection.sendall(b"zINSTREAM\0")
            for offset in range(0, len(data), 65536):
                chunk = data[offset : offset + 65536]
                connection.sendall(struct.pack("!I", len(chunk)) + chunk)
            connection.sendall(b"\0\0\0\0")
            response = bytearray()
            while b"\0" not in response and len(response) < MAX_RESPONSE_BYTES:
                chunk = connection.recv(MAX_RESPONSE_BYTES - len(response))
                if not chunk:
                    break
                response.extend(chunk)
    except OSError as error:
        raise HTTPException(503, "Receipt scanner unavailable; no receipt was saved") from error
    if b"\0" not in response or len(response) > MAX_RESPONSE_BYTES:
        raise HTTPException(503, "Receipt scan response was incomplete; no receipt was saved")
    result = bytes(response).split(b"\0", 1)[0]
    if result == b"stream: OK":
        return "clean"
    if result.startswith(b"stream: ") and result.endswith(b" FOUND"):
        raise HTTPException(422, "Receipt rejected by malware scanning")
    raise HTTPException(503, "Receipt scan could not be confirmed; no receipt was saved")
