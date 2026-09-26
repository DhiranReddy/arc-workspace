"""Images pasted into a story or a comment.

ponytail: an image is served to whoever has its address, without a sign-in --
an <img> in a page cannot send the bearer token. The address is a random UUID
nobody can guess or list, the same bargain Slack and GitHub make; signed,
expiring URLs are the upgrade if that is not enough.
"""

import base64
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from ..dependencies import current_user, require_project_member
from ..models import Attachment, AttachmentSaved
from ..store import store

router = APIRouter(tags=["attachments"])

MAX_BYTES = 5 * 1024 * 1024

# What a file is, by its first bytes -- not by what the upload says it is. SVG
# is not among them: it can carry script.
SIGNATURES = {
    b"\x89PNG\r\n\x1a\n": "image/png",
    b"\xff\xd8\xff": "image/jpeg",
    b"GIF87a": "image/gif",
    b"GIF89a": "image/gif",
}


def _kind(data: bytes) -> str | None:
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return next((kind for start, kind in SIGNATURES.items() if data.startswith(start)), None)


@router.post(
    "/projects/{project_id}/attachments", response_model=AttachmentSaved, status_code=201
)
async def upload_image(
    project_id: UUID, request: Request, user: dict[str, str] = Depends(current_user)
) -> AttachmentSaved:
    """Keep an image, sent as the request's whole body. Its address comes back,
    to be written into the text as ![image](address)."""
    require_project_member(project_id, user)
    # Read up to the limit and no further, rather than holding whatever is sent.
    data = b""
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_BYTES:
            raise HTTPException(status_code=413, detail="Images can be up to 5 MB")
    kind = _kind(data)
    if not kind:
        raise HTTPException(status_code=415, detail="Only PNG, JPEG, GIF and WebP images")
    saved = store.add_attachment(
        Attachment(
            project_id=project_id,
            uploaded_by=UUID(user["id"]),
            content_type=kind,
            data=base64.b64encode(data).decode(),
        )
    )
    return AttachmentSaved(id=saved.id, url=f"/attachments/{saved.id}")


@router.get("/attachments/{attachment_id}")
def show_image(attachment_id: UUID) -> Response:
    attachment = store.get_attachment(attachment_id)
    if not attachment:
        raise HTTPException(status_code=404, detail="Not found")
    return Response(
        base64.b64decode(attachment.data),
        media_type=attachment.content_type,
        headers={
            # It never changes, so a browser need only fetch it once.
            "Cache-Control": "private, max-age=31536000, immutable",
            # Shown as the image it is, never run as anything else.
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )
