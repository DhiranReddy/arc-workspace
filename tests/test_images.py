"""Decode real rasters and refuse malformed or resource-heavy uploads."""

import struct
import threading
import zlib
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app import images
from tests.image_fixtures import raster


@pytest.mark.parametrize("kind", ["PNG", "JPEG", "GIF", "WEBP"])
def test_real_supported_formats_are_decoded(kind):
    assert (
        images.validate_image(raster(kind)) == f"image/{'jpeg' if kind == 'JPEG' else kind.lower()}"
    )


@pytest.mark.parametrize("kind", ["PNG", "GIF", "WEBP"])
def test_animated_formats_are_decoded(kind):
    assert images.validate_image(raster(kind, frames=2)).startswith("image/")


@pytest.mark.parametrize("kind", ["PNG", "JPEG", "GIF", "WEBP"])
def test_truncated_or_appended_images_are_rejected(kind):
    data = raster(kind)
    for invalid in (data[: len(data) // 2], data + b"<script>trailing content</script>"):
        with pytest.raises(HTTPException) as error:
            images.validate_image(invalid)
        assert error.value.status_code == 422


def test_png_checksum_corruption_is_rejected():
    data = bytearray(raster())
    data[-1] ^= 0xFF
    with pytest.raises(HTTPException) as error:
        images.validate_image(bytes(data))
    assert error.value.status_code == 422


def test_valid_container_with_corrupted_compressed_pixels_is_rejected():
    data = bytearray(raster())
    tag = data.index(b"IDAT")
    length = struct.unpack(">I", data[tag - 4 : tag])[0]
    data[tag + 4 : tag + 4 + length] = b"\0" * length
    crc = zlib.crc32(data[tag : tag + 4 + length]) & 0xFFFFFFFF
    data[tag + 4 + length : tag + 8 + length] = struct.pack(">I", crc)
    with pytest.raises(HTTPException) as error:
        images.validate_image(bytes(data))
    assert error.value.status_code == 422


@pytest.mark.parametrize("size", [(8193, 1), (5000, 5000), (100_000, 100_000)])
def test_oversized_png_headers_are_rejected_before_pixel_decoding(size):
    data = bytearray(raster())
    data[16:24] = struct.pack(">II", *size)
    data[29:33] = struct.pack(">I", zlib.crc32(data[12:29]) & 0xFFFFFFFF)
    with patch.object(images.Image.Image, "load") as load:
        with pytest.raises(HTTPException) as error:
            images.validate_image(bytes(data))
        assert error.value.status_code == 413
        load.assert_not_called()


def test_later_animation_frame_corruption_is_rejected():
    data = bytearray(raster("PNG", frames=2))
    offset = data.index(b"fdAT")
    data[offset + 8] ^= 0xFF
    with pytest.raises(HTTPException) as error:
        images.validate_image(bytes(data))
    assert error.value.status_code == 422


def test_animation_frame_and_total_pixel_limits_are_enforced(monkeypatch):
    data = raster("GIF", frames=2)
    monkeypatch.setattr(images, "MAX_FRAMES", 1)
    with pytest.raises(HTTPException) as error:
        images.validate_image(data)
    assert error.value.status_code == 413
    monkeypatch.setattr(images, "MAX_FRAMES", 100)
    monkeypatch.setattr(images, "MAX_TOTAL_PIXELS", 20)
    with pytest.raises(HTTPException) as error:
        images.validate_image(data)
    assert error.value.status_code == 413


def test_decoder_saturation_fails_without_queueing_and_recovers(monkeypatch):
    slots = threading.BoundedSemaphore(1)
    monkeypatch.setattr(images, "_decoders", slots)
    slots.acquire()
    with pytest.raises(HTTPException) as error:
        images.validate_image(raster())
    assert error.value.status_code == 503
    slots.release()
    assert images.validate_image(raster()) == "image/png"
    with pytest.raises(HTTPException):
        images.validate_image(raster()[:-1])
    assert images.validate_image(raster()) == "image/png"


def test_receipt_allowlist_does_not_accept_gif_and_webp():
    for kind in ("GIF", "WEBP"):
        with pytest.raises(HTTPException) as error:
            images.validate_image(raster(kind), ("PNG", "JPEG"))
        assert error.value.status_code == 415
