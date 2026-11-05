"""Private images pasted into a story or a comment."""

import base64
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool

from ..dependencies import current_user, require_project_member
from ..images import validate_image
from ..models import Attachment, AttachmentSaved
from ..store import store

router = APIRouter(tags=["attachments"])

MAX_BYTES = 5 * 1024 * 1024
MAX_PROJECT_BYTES = 100 * 1024 * 1024


@router.post("/projects/{project_id}/attachments", response_model=AttachmentSaved, status_code=201)
async def upload_image(
    project_id: UUID, request: Request, user: dict[str, str] = Depends(current_user)
) -> AttachmentSaved:
    """Keep an image, sent as the request's whole body. Its address comes back,
    to be written into the text as ![image](address)."""
    await run_in_threadpool(require_project_member, project_id, user)
    # Read up to the limit and no further, rather than holding whatever is sent.
    data = b""
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BYTES:
            raise HTTPException(status_code=413, detail="Images can be up to 5 MB")
        data += chunk
    kind = await run_in_threadpool(validate_image, data)
    actor = UUID(user["id"])
    encoded = base64.b64encode(data).decode()

    def apply() -> Attachment:
        # Membership can change while a slow request body is arriving.
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        require_project_member(project_id, fresh)
        existing = store.get_project_attachments(project_id)
        # Exact upload retries must not consume quota or create orphan copies.
        # Keep reuse scoped to the uploader, after rechecking current access.
        for item in existing:
            if item.uploaded_by == actor and item.content_type == kind and item.data == encoded:
                return item
        used = sum(item.size_bytes or len(base64.b64decode(item.data)) for item in existing)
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
                data=encoded,
                size_bytes=len(data),
            )
        )

    saved = await run_in_threadpool(store.atomic, apply)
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
