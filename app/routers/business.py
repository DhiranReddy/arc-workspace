"""Versioned timesheets and expense approvals. No payroll or money movement."""

import base64
import csv
import hashlib
import io
import json
from datetime import UTC, date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool

from ..business_models import (
    BusinessDecision,
    BusinessOperation,
    Decision,
    Expense,
    ExpenseReceipt,
    ExpenseSave,
    Sheet,
    SheetSave,
    Submit,
)
from ..company import (
    direct_reviewer,
    expense_issues,
    expense_warnings,
    policy,
    public_name,
    review_business,
)
from ..config import settings
from ..dependencies import current_user
from ..store import store
from ..workspace import identity
from .access import organization_for

router = APIRouter(tags=["company operations"])

# CSV responses are rendered in memory today. Keep them bounded until exports
# move to a streamed/background artifact pipeline.
MAX_EXPORT_ROWS = 5_000


def require_week(week):
    if week.weekday() != 0:
        raise HTTPException(422, "Choose the Monday of the week")
    return week


def eligible(org, reviewer, employee, kind="sheet"):
    return direct_reviewer(org, reviewer, employee, kind)


def require_expenses(org):
    if not policy(org).expense_enabled:
        raise HTTPException(
            409,
            "Expense claims are disabled until an organization admin configures the policy",
        )


def require_receipt_uploads():
    if not settings.receipt_uploads_enabled:
        raise HTTPException(
            409,
            "Receipt uploads are not available in this Arc deployment",
        )


def require_timesheets(org):
    if not policy(org).timesheet_enabled:
        raise HTTPException(
            409,
            "Time entry is disabled until an organization admin enables its policy",
        )


def visible(org, record, actor):
    return (
        record.user_id == actor
        or actor in org.admin_ids
        or (isinstance(record, Expense) and actor in org.finance_ids and record.status != "draft")
        or (
            record.status != "draft"
            and review_business(
                org, record, actor, "expense" if isinstance(record, Expense) else "sheet"
            )
        )
    )


def record_for(org, kind, record_id, actor):
    rows = store.workspace_records(kind, id=record_id, organization_id=org.id)
    if not rows or not visible(org, rows[0], actor):
        raise HTTPException(404, "Record not found")
    return rows[0]


def fresh_user(user):
    # Authentication precedes the write lock (and receipt streaming). A reset
    # or deleted account while waiting must not authorize a financial mutation.
    fresh = store.get_user(UUID(user["id"]))
    if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(401, "Invalid or expired token")
    return fresh


def execute(org_id, user, payload, record_id, action, callback):
    actor = UUID(user["id"])
    fingerprint = hashlib.sha256(
        json.dumps(
            {
                "action": action,
                "record_id": str(record_id),
                "body": payload.model_dump(mode="json"),
            },
            sort_keys=True,
        ).encode()
    ).hexdigest()

    def apply():
        org = organization_for(org_id, fresh_user(user))
        previous = store.workspace_records("business_operations", id=payload.operation_id)
        if previous:
            receipt = previous[0]
            if (
                receipt.organization_id != org.id
                or receipt.actor_id != actor
                or receipt.fingerprint != fingerprint
            ):
                raise HTTPException(409, "This operation ID has already been used")
            # Permission is checked again, including after role revocation.
            kind = "time_sheets" if action.startswith("sheet") else "expense_claims"
            current = record_for(org, kind, record_id, actor)
            if action.endswith("decision") and payload.action != "withdraw":
                if payload.action != "record_paid" and not review_business(
                    org, current, actor, "sheet" if kind == "time_sheets" else "expense"
                ):
                    raise HTTPException(403, "Approval access changed")
                if payload.action == "record_paid" and (
                    actor == current.user_id or actor not in org.admin_ids + org.finance_ids
                ):
                    raise HTTPException(
                        403, "Only finance or organization admins record reimbursements"
                    )
            return receipt.result
        result = callback(org, actor)
        store.save_workspace_record(
            "business_operations",
            BusinessOperation(
                id=payload.operation_id,
                organization_id=org.id,
                actor_id=actor,
                user_id=result.user_id,
                record_id=record_id,
                fingerprint=fingerprint,
                result=result.model_dump(mode="json"),
            ),
        )
        return result

    return store.atomic(apply)


def bump(kind, record):
    record.version += 1
    record.updated_at = datetime.now(UTC)
    return store.save_workspace_record(kind, record)


def check_version(record, expected):
    if (record.version if record else 0) != expected:
        raise HTTPException(409, "This record changed. Refresh and review the latest version")


@router.get("/organizations/{org_id}/operations")
def operations(
    org_id: UUID,
    week: date,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user=Depends(current_user),
):
    org = organization_for(org_id, user)
    require_week(week)
    actor = UUID(user["id"])
    response.headers["Cache-Control"] = "no-store"
    sheets = [
        row
        for row in store.workspace_records("time_sheets", organization_id=org.id, week=week)
        if visible(org, row, actor)
    ]
    claims = [
        row
        for row in store.workspace_records("expense_claims", organization_id=org.id)
        if visible(org, row, actor)
    ]
    allowed = {actor} | {row.user_id for row in sheets + claims}
    if actor in org.admin_ids:
        allowed.update(org.member_ids)
    # Public names only; unassigned managers do not receive an org directory.
    people = [
        {
            "id": person,
            "name": public_name(person),
        }
        for person in org.member_ids
        if person in allowed
    ]
    reviewers = [
        {
            "id": person,
            "name": public_name(person),
        }
        for person in org.member_ids
        if eligible(org, person, actor)
    ]
    projects = [
        {"id": p.id, "name": p.name}
        for p in store.get_organization_projects(org.id)
        if actor in p.member_ids
    ]
    history = [
        event
        for row in sheets + claims
        for event in store.workspace_records(
            "business_decisions", record_id=row.id, organization_id=org.id
        )
    ]
    totals = {
        "sheets": len(sheets),
        "review_queue": 0,
        "expenses": len(claims),
        "history": len(history),
    }

    def page(rows, key):
        totals[key] = len(rows)
        return rows if limit is None else rows[offset : offset + limit]

    def dto(record):
        kind = "expense" if isinstance(record, Expense) else "sheet"
        can_review = review_business(org, record, actor, kind)
        return {
            **record.model_dump(mode="json"),
            "can_review": can_review,
            "can_record_paid": kind == "expense"
            and actor != record.user_id
            and actor in org.admin_ids + org.finance_ids,
            **(
                {
                    "policy_issues": expense_issues(org, record),
                    "warnings": expense_warnings(org, record),
                }
                if kind == "expense"
                else {}
            ),
        }

    queue = [
        row
        for row in store.workspace_records(
            "time_sheets", organization_id=org.id, status="submitted"
        )
        if row.week != week and row.user_id != actor and visible(org, row, actor)
    ]
    totals["review_queue"] = len(queue)
    allowed.update(row.user_id for row in queue)
    for person in org.member_ids:
        if person in allowed and not any(item["id"] == person for item in people):
            member = store.get_member(person)
            people.append({"id": person, "name": member.name if member else "Team member"})
    for key, total in totals.items():
        response.headers[f"X-{key.replace('_', '-')}-Total-Count"] = str(total)
    return {
        "organization_id": org.id,
        "name": org.name,
        "week": week,
        "admin": actor in org.admin_ids,
        "finance": actor in org.finance_ids,
        "policy": policy(org),
        "people": people,
        "reviewers": reviewers,
        "expense_reviewers": [
            {"id": person, "name": public_name(person)}
            for person in org.member_ids
            if eligible(org, person, actor, "expense")
        ],
        "projects": projects,
        "sheets": [dto(row) for row in page(sheets, "sheets")],
        "review_queue": [dto(row) for row in page(queue, "review_queue")],
        "expenses": [dto(row) for row in page(claims, "expenses")],
        "history": page(history, "history"),
    }


@router.put("/organizations/{org_id}/timesheets/{week}")
def save_sheet(org_id: UUID, week: date, payload: SheetSave, user=Depends(current_user)):
    require_week(week)
    record_id = identity(user["id"], f"sheet:{org_id}:{week}")

    def apply(org, actor):
        require_timesheets(org)
        existing = store.workspace_records("time_sheets", id=record_id)
        record = existing[0] if existing else None
        check_version(record, payload.expected_version)
        if record and record.status not in ("draft", "returned"):
            raise HTTPException(
                409,
                "Submitted and approved weeks are locked; withdraw a pending week before editing",
            )
        days = {}
        sources = set()
        used = {
            entry.source_log_id
            for other in store.workspace_records(
                "time_sheets", organization_id=org.id, user_id=actor
            )
            if other.id != record_id
            for entry in other.entries
            if entry.source_log_id
        }
        for entry in payload.entries:
            if not week <= entry.day <= week + timedelta(days=6):
                raise HTTPException(422, "Every entry must fall within the selected week")
            days[entry.day] = days.get(entry.day, 0) + entry.minutes
            if days[entry.day] > 1440:
                raise HTTPException(422, "A day cannot contain more than 24 hours")
            if entry.project_id:
                project = store.get_project(entry.project_id)
                if (
                    not project
                    or project.organization_id != org.id
                    or actor not in project.member_ids
                ):
                    raise HTTPException(404, "Choose one of your organization workspaces")
            if entry.source_log_id:
                if entry.source_log_id in used or entry.source_log_id in sources:
                    raise HTTPException(409, "A timer log can be imported only once")
                logs = [
                    log
                    for project in store.get_organization_projects(org.id)
                    if actor in project.member_ids
                    for log in store.get_project_work_logs(project)
                    if log.id == entry.source_log_id
                    and log.member_id == actor
                    and log.issue_id
                    and project.id == entry.project_id
                ]
                if (
                    not logs
                    or logs[0].logged_at.astimezone(ZoneInfo(payload.timezone)).date() != entry.day
                ):
                    raise HTTPException(422, "Import only your own timer log on its recorded day")
                sources.add(entry.source_log_id)
        record = record or Sheet(id=record_id, organization_id=org.id, user_id=actor, week=week)
        record.entries = payload.entries
        record.timezone = payload.timezone
        record.status = "draft"
        return bump("time_sheets", record)

    return execute(org_id, user, payload, record_id, "sheet.save", apply)


@router.put("/organizations/{org_id}/expenses/{claim_id}")
def save_expense(org_id: UUID, claim_id: UUID, payload: ExpenseSave, user=Depends(current_user)):
    if claim_id != payload.id:
        raise HTTPException(422, "The claim ID must match its address")

    def apply(org, actor):
        existing = store.workspace_records("expense_claims", id=claim_id)
        record = existing[0] if existing else None
        if record and (record.organization_id != org.id or record.user_id != actor):
            raise HTTPException(404, "Claim not found")
        require_expenses(org)
        check_version(record, payload.expected_version)
        if record and record.status not in ("draft", "returned"):
            raise HTTPException(409, "Submitted, approved and reimbursed claims are locked")
        if payload.expense_date > datetime.now(ZoneInfo(payload.timezone)).date():
            raise HTTPException(422, "An expense cannot be dated in the future")
        values = payload.model_dump(exclude={"operation_id", "expected_version"})
        record = record or Expense(organization_id=org.id, user_id=actor, **values)
        for field, value in values.items():
            setattr(record, field, value)
        record.status = "draft"
        return bump("expense_claims", record)

    return execute(org_id, user, payload, claim_id, "expense.save", apply)


def submit_record(org_id, kind, record_id, payload, user):
    def apply(org, actor):
        record = record_for(org, kind, record_id, actor)
        if record.user_id != actor:
            raise HTTPException(403, "Only the requester submits this record")
        check_version(record, payload.expected_version)
        if record.status not in ("draft", "returned"):
            raise HTTPException(409, "Only a draft or returned record can be submitted")
        if not eligible(
            org, payload.reviewer_id, actor, "sheet" if kind == "time_sheets" else "expense"
        ):
            raise HTTPException(422, "Choose another current manager or organization admin")
        if kind == "time_sheets":
            require_timesheets(org)
            if not record.entries:
                raise HTTPException(422, "Add time before submitting your week")
            if any(
                entry.day > datetime.now(ZoneInfo(record.timezone)).date()
                for entry in record.entries
            ):
                raise HTTPException(422, "Submit time already worked, not future dates")
            for index, entry in enumerate(record.entries):
                if entry.start_minute is not None and any(
                    other.day == entry.day
                    and other.start_minute is not None
                    and other.start_minute < entry.end_minute
                    and entry.start_minute < other.end_minute
                    for other in record.entries[index + 1 :]
                ):
                    raise HTTPException(422, "Resolve overlapping time intervals before submitting")
        else:
            require_expenses(org)
            issues = expense_issues(org, record)
            if issues:
                raise HTTPException(422, "; ".join(issues))
            record.policy_snapshot = policy(org).model_dump(mode="json")
        record.status, record.reviewer_id, record.review_comment = (
            "submitted",
            payload.reviewer_id,
            "",
        )
        store.save_workspace_record(
            "business_decisions",
            BusinessDecision(
                id=payload.operation_id,
                organization_id=org.id,
                actor_id=actor,
                user_id=record.user_id,
                record_id=record.id,
                action="submitted",
            ),
        )
        return bump(kind, record)

    return execute(
        org_id,
        user,
        payload,
        record_id,
        "sheet.submit" if kind == "time_sheets" else "expense.submit",
        apply,
    )


@router.post("/organizations/{org_id}/timesheets/{record_id}/submit")
def submit_sheet(org_id: UUID, record_id: UUID, payload: Submit, user=Depends(current_user)):
    return submit_record(org_id, "time_sheets", record_id, payload, user)


@router.post("/organizations/{org_id}/expenses/{record_id}/submit")
def submit_expense(org_id: UUID, record_id: UUID, payload: Submit, user=Depends(current_user)):
    return submit_record(org_id, "expense_claims", record_id, payload, user)


def decide(org_id, kind, record_id, payload, user):
    def apply(org, actor):
        record = record_for(org, kind, record_id, actor)
        check_version(record, payload.expected_version)
        if payload.action == "withdraw":
            if actor != record.user_id or record.status != "submitted":
                raise HTTPException(409, "Only your pending submission can be withdrawn")
            record.status, record.reviewer_id = "draft", None
        else:
            if actor == record.user_id:
                raise HTTPException(403, "You cannot approve or reimburse your own request")
            if payload.action != "record_paid" and not review_business(
                org, record, actor, "sheet" if kind == "time_sheets" else "expense"
            ):
                raise HTTPException(
                    403, "Only the assigned reviewer or organization admin can review"
                )
            if payload.action == "record_paid":
                if (
                    kind != "expense_claims"
                    or actor not in org.admin_ids + org.finance_ids
                    or record.status != "approved"
                ):
                    raise HTTPException(
                        409,
                        "Finance or an organization admin can record payment "
                        "of approved expenses only",
                    )
                if not payload.payment_reference.strip():
                    raise HTTPException(422, "Enter the external payment reference")
                record.status, record.payment_reference, record.paid_at = (
                    "paid",
                    payload.payment_reference.strip(),
                    datetime.now(UTC),
                )
            else:
                if record.status != "submitted":
                    raise HTTPException(409, "Only pending submissions can be reviewed")
                if (
                    kind == "expense_claims"
                    and payload.action == "approve"
                    and expense_warnings(org, record)
                    and len(payload.comment.strip()) < 10
                ):
                    raise HTTPException(
                        422, "Document the duplicate-receipt review using at least 10 characters"
                    )
                if payload.action == "return" and not payload.comment.strip():
                    raise HTTPException(422, "Explain what needs correcting")
                record.status = "approved" if payload.action == "approve" else "returned"
                record.review_comment = payload.comment.strip()
        store.save_workspace_record(
            "business_decisions",
            BusinessDecision(
                id=payload.operation_id,
                organization_id=org.id,
                actor_id=actor,
                user_id=record.user_id,
                record_id=record.id,
                action=payload.action,
                comment=payload.comment.strip(),
            ),
        )
        return bump(kind, record)

    return execute(
        org_id,
        user,
        payload,
        record_id,
        "sheet.decision" if kind == "time_sheets" else "expense.decision",
        apply,
    )


@router.post("/organizations/{org_id}/timesheets/{record_id}/decision")
def decide_sheet(org_id: UUID, record_id: UUID, payload: Decision, user=Depends(current_user)):
    return decide(org_id, "time_sheets", record_id, payload, user)


@router.post("/organizations/{org_id}/expenses/{record_id}/decision")
def decide_expense(org_id: UUID, record_id: UUID, payload: Decision, user=Depends(current_user)):
    return decide(org_id, "expense_claims", record_id, payload, user)


@router.post("/organizations/{org_id}/expenses/{record_id}/receipt")
async def upload_receipt(
    org_id: UUID,
    record_id: UUID,
    request: Request,
    expected_version: int,
    user=Depends(current_user),
):
    # Authenticate before reading the file. Never share the story attachment URL.
    actor = UUID(user["id"])

    def initial_scope():
        org = organization_for(org_id, user)
        require_expenses(org)
        require_receipt_uploads()
        initial = record_for(org, "expense_claims", record_id, actor)
        if initial.user_id != actor:
            raise HTTPException(403, "Only the requester attaches receipts")

    await run_in_threadpool(initial_scope)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 5 * 1024 * 1024:
            raise HTTPException(413, "Receipts can be up to 5 MB")
        data.extend(chunk)
    kind = next(
        (
            mime
            for signature, mime in (
                (b"%PDF-", "application/pdf"),
                (b"\x89PNG\r\n\x1a\n", "image/png"),
                (b"\xff\xd8\xff", "image/jpeg"),
            )
            if data.startswith(signature)
        ),
        None,
    )
    if not kind:
        raise HTTPException(415, "Attach a PDF, PNG or JPEG receipt")
    digest = hashlib.sha256(data).hexdigest()
    from ..receipts import scan_receipt

    scan_status = await run_in_threadpool(scan_receipt, bytes(data))
    if kind != "application/pdf":
        from ..images import validate_image

        kind = await run_in_threadpool(validate_image, bytes(data), ("PNG", "JPEG"))

    def apply():
        org = organization_for(org_id, fresh_user(user))
        record = record_for(org, "expense_claims", record_id, actor)
        if record.user_id != actor:
            raise HTTPException(403, "Only the requester attaches receipts")
        if record.status not in ("draft", "returned"):
            raise HTTPException(409, "Receipts on submitted and approved claims are locked")
        if record.receipt_id:
            previous = store.workspace_records("expense_receipts", id=record.receipt_id)
            if previous and previous[0].digest == digest:
                return record
        check_version(record, expected_version)
        quota = policy(org).receipt_quota_mb * 1024 * 1024
        current_size = store.sum_workspace_payload_bytes(
            "expense_receipts", organization_id=org.id, exclude_id=record.receipt_id
        )
        if current_size + len(data) > quota:
            raise HTTPException(
                413, "Company receipt storage limit reached; ask an admin to review the quota"
            )
        receipt = store.save_workspace_record(
            "expense_receipts",
            ExpenseReceipt(
                organization_id=org.id,
                user_id=actor,
                record_id=record.id,
                content_type=kind,
                digest=digest,
                data=base64.b64encode(data).decode(),
                size_bytes=len(data),
                scan_status=scan_status,
            ),
        )
        if record.receipt_id:
            store.delete_where("expense_receipts", id=record.receipt_id)
        record.receipt_id = receipt.id
        return bump("expense_claims", record)

    return await run_in_threadpool(store.atomic, apply)


@router.get("/organizations/{org_id}/expenses/{record_id}/receipt")
def download_receipt(org_id: UUID, record_id: UUID, user=Depends(current_user)):
    require_receipt_uploads()
    org = organization_for(org_id, user)
    record = record_for(org, "expense_claims", record_id, UUID(user["id"]))
    rows = store.workspace_records(
        "expense_receipts", id=record.receipt_id, organization_id=org.id, record_id=record.id
    )
    if not rows:
        raise HTTPException(404, "Receipt not found")
    row = rows[0]
    suffix = {"application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg"}[row.content_type]
    return Response(
        base64.b64decode(row.data),
        media_type=row.content_type,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="arc-receipt-{record.id}.{suffix}"',
        },
    )


@router.get("/organizations/{org_id}/timesheets-export")
def export_week(org_id: UUID, week: date, user=Depends(current_user)):
    org = organization_for(org_id, user, admin=True)
    require_week(week)
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(
        ["Member ID", "Name", "Week", "Status", "Day", "Minutes", "Workspace ID", "Activity"]
    )

    # Spreadsheet imports must not interpret names/notes as formulas.
    def safe(value):
        text = str(value)
        return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) else text

    sheets = store.workspace_records("time_sheets", organization_id=org.id, week=week)
    entry_count = sum(len(row.entries) for row in sheets)
    if entry_count + len(org.member_ids) > MAX_EXPORT_ROWS:
        raise HTTPException(422, "This export is too large; choose a smaller scope")
    for row in sheets:
        person = store.get_member(row.user_id)
        for entry in row.entries:
            writer.writerow(
                [
                    row.user_id,
                    safe(person.name if person else "Former member"),
                    row.week,
                    row.status,
                    entry.day,
                    entry.minutes,
                    entry.project_id or "",
                    safe(entry.note),
                ]
            )
    started = {
        row.user_id
        for row in store.workspace_records("time_sheets", organization_id=org.id, week=week)
        if row.entries
    }
    for actor in org.member_ids:
        if actor not in started:
            member = store.get_member(actor)
            writer.writerow(
                [
                    actor,
                    safe(member.name if member else "Team member"),
                    week,
                    "Not started",
                    week,
                    0,
                    "",
                    "",
                ]
            )
    return Response(
        output.getvalue(),
        media_type="text/csv",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="arc-timesheets-{week}.csv"',
        },
    )


@router.get("/organizations/{org_id}/expenses-export")
def export_expenses(org_id: UUID, user=Depends(current_user)):
    org = organization_for(org_id, user)
    if UUID(user["id"]) not in org.admin_ids + org.finance_ids:
        raise HTTPException(403, "Only finance or organization admins export expenses")
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(
        [
            "Claim ID",
            "Member ID",
            "Name",
            "Expense date",
            "Title",
            "Currency",
            "Amount",
            "Status",
            "Payment reference",
        ]
    )

    def safe(value):
        text = str(value)
        return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) else text

    claims = store.workspace_records("expense_claims", organization_id=org.id)
    if len(claims) > MAX_EXPORT_ROWS:
        raise HTTPException(422, "This export is too large; choose a smaller scope")
    for row in claims:
        if not visible(org, row, UUID(user["id"])):
            continue
        member = store.get_member(row.user_id)
        writer.writerow(
            [
                row.id,
                row.user_id,
                safe(member.name if member else "Former member"),
                row.expense_date,
                safe(row.title),
                row.currency,
                row.amount,
                row.status,
                safe(row.payment_reference),
            ]
        )
    return Response(
        output.getvalue(),
        media_type="text/csv",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": 'attachment; filename="arc-expenses.csv"',
        },
    )
