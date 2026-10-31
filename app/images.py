"""Bounded validation of untrusted raster uploads; never relax truncated loading."""

import base64
import binascii
import struct
import threading
import warnings
import zlib
from io import BytesIO

from fastapi import HTTPException
from PIL import Image, UnidentifiedImageError

MAX_BYTES = 5 * 1024 * 1024
MAX_DIMENSION = 8192
MAX_PIXELS = 20_000_000
MAX_TOTAL_PIXELS = 40_000_000
MAX_FRAMES = 100
_decoders = threading.BoundedSemaphore(2)
_MIME = {"PNG": "image/png", "JPEG": "image/jpeg", "GIF": "image/gif", "WEBP": "image/webp"}


def _format(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "PNG"
    if data.startswith(b"\xff\xd8\xff"):
        return "JPEG"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "GIF"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "WEBP"
    return None


def _container_ends(data, kind):
    # Check container boundaries/terminators. Metadata inside a valid image
    # remains untrusted; decoding is not a malware/polyglot scanner.
    if kind == "JPEG":
        return data.endswith(b"\xff\xd9")
    if kind == "GIF":
        return data.endswith(b";")
    if kind == "WEBP":
        return len(data) >= 12 and struct.unpack("<I", data[4:8])[0] + 8 == len(data)
    offset = 8
    while offset + 12 <= len(data):
        length = struct.unpack(">I", data[offset : offset + 4])[0]
        end = offset + length + 12
        if end > len(data):
            return False
        crc = zlib.crc32(memoryview(data)[offset + 4 : end - 4]) & 0xFFFFFFFF
        if crc != struct.unpack(">I", data[end - 4 : end])[0]:
            return False
        if data[offset + 4 : offset + 8] == b"IEND":
            return length == 0 and end == len(data)
        offset = end
    return False


def _pixels(image):
    width, height = image.size
    if (
        width <= 0
        or height <= 0
        or max(width, height) > MAX_DIMENSION
        or width * height > MAX_PIXELS
    ):
        raise HTTPException(413, "Images must be at most 8192 pixels per side and 20 megapixels")
    return width * height


def validate_image(data: bytes, allowed=("PNG", "JPEG", "GIF", "WEBP")) -> str:
    """Verify structure, then decode every frame within explicit resource ceilings.

    Call from a worker thread, outside transactions. The original bytes are
    preserved for private serving and exact-upload retry matching.
    """
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "Images can be up to 5 MB")
    kind = _format(data)
    if kind not in allowed:
        raise HTTPException(415, "Unsupported image type")
    if not _decoders.acquire(blocking=False):
        raise HTTPException(503, "Image validation is busy. Try again shortly")
    try:
        if not _container_ends(data, kind):
            raise HTTPException(422, "The image is damaged, incomplete or has an invalid container")
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(data), formats=list(allowed)) as image:
                if image.format != kind:
                    raise HTTPException(422, "The image format could not be confirmed")
                _pixels(image)
                image.verify()
            # verify() checks structure; load() catches damaged compressed pixels.
            with Image.open(BytesIO(data), formats=list(allowed)) as image:
                total = 0
                for index in range(MAX_FRAMES + 1):
                    try:
                        image.seek(index)
                    except EOFError:
                        break
                    total += _pixels(image)
                    if index >= MAX_FRAMES or total > MAX_TOTAL_PIXELS:
                        raise HTTPException(413, "Animated images exceed the frame or pixel limit")
                    image.load()
        return _MIME[kind]
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
        raise HTTPException(413, "The image dimensions exceed the safe decoding limit") from error
    except (
        UnidentifiedImageError,
        OSError,
        ValueError,
        SyntaxError,
        EOFError,
        struct.error,
    ) as error:
        raise HTTPException(
            422, "The image could not be decoded. Choose a complete, valid image"
        ) from error
    finally:
        _decoders.release()


def validate_avatar(value: str) -> None:
    """Profile updates run in a worker too; data URLs need the same decode checks."""
    if not isinstance(value, str):
        raise HTTPException(422, "A photo must be an image data URL or an empty string")
    if not value:
        return
    try:
        header, encoded = value.split(",", 1)
        data = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error) as error:
        raise HTTPException(422, "The photo data could not be decoded") from error
    actual = validate_image(data, ("PNG", "JPEG", "WEBP"))
    if header != f"data:{actual};base64":
        raise HTTPException(422, "The photo type does not match its image data")
