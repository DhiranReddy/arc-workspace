"""Private images pasted into a story or a comment."""

import base64
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from ..dependencies import current_user, require_project_member
from ..models import Attachment, AttachmentSaved
from ..store import store

router = APIRouter(tags=["attachments"])

MAX_BYTES = 5 * 1024 * 1024
MAX_PROJECT_BYTES = 100 * 1024 * 1024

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


@router.post("/projects/{project_id}/attachments", response_model=AttachmentSaved, status_code=201)
async def upload_image(
    project_id: UUID, request: Request, user: dict[str, str] = Depends(current_user)
) -> AttachmentSaved:
    """Keep an image, sent as the request's whole body. Its address comes back,
    to be written into the text as ![image](address)."""
    require_project_member(project_id, user)
    # Read up to the limit and no further, rather than holding whatever is sent.
    data = b""
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BYTES:
            raise HTTPException(status_code=413, detail="Images can be up to 5 MB")
        data += chunk
    kind = _kind(data)
    if not kind:
        raise HTTPException(status_code=415, detail="Only PNG, JPEG, GIF and WebP images")
    actor = UUID(user["id"])

    def apply() -> Attachment:
        # Membership can change while a slow request body is arriving.
        fresh = store.get_user(actor)
        if not fresh:
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        require_project_member(project_id, fresh)
        used = sum(
            item.size_bytes or len(base64.b64decode(item.data))
            for item in store.get_project_attachments(project_id)
        )
        if used + len(data) > MAX_PROJECT_BYTES:
            raise HTTPException(
                status_code=413,
                detail="This project has reached its 100 MB attachment storage limit",
            )
        return store.add_attachment(
            Attachment(
                project_id=project_id,
                uploaded_by=actor,
                content_type=kind,
                data=base64.b64encode(data).decode(),
                size_bytes=len(data),
            )
        )

    saved = store.atomic(apply)
    return AttachmentSaved(id=saved.id, url=f"/attachments/{saved.id}")


@router.get("/attachments/{attachment_id}")
def show_image(attachment_id: UUID, user: dict[str, str] = Depends(current_user)) -> Response:
    attachment = store.get_attachment(attachment_id)
    if not attachment:
        raise HTTPException(status_code=404, detail="Not found")
    require_project_member(attachment.project_id, user)
    return Response(
        base64.b64decode(attachment.data),
        media_type=attachment.content_type,
        headers={
            # Authorization may change when someone leaves the project.
            "Cache-Control": "private, no-store",
            # Shown as the image it is, never run as anything else.
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )
