"""Company authorization and policy calculations, shared by existing workflows."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from fastapi import HTTPException

from .company_models import Employee, Policy
from .dependencies import is_manager_of
from .store import store
from .workspace import identity


def public_name(actor):
    member = store.get_member(actor)
    if member:
        return member.name
    return (store.get_user(actor) or {}).get("name", "Former member")


def policy(org):
    return next(
        iter(store.workspace_records("company_policies", id=org.id)),
        Policy(id=org.id, organization_id=org.id),
    )


def employee(org, actor):
    key = identity(actor, f"employee:{org.id}")
    return next(
        iter(store.workspace_records("company_employees", id=key)),
        Employee(id=key, organization_id=org.id, user_id=actor),
    )


def direct_reviewer(org, actor, subject, kind="sheet"):
    if actor == subject or actor not in org.member_ids or subject not in org.member_ids:
        return False
    return (
        actor in org.admin_ids
        or (kind == "expense" and actor in org.finance_ids)
        or any(
            is_manager_of(project, {"id": str(actor)}, subject)
            for project in store.get_organization_projects(org.id)
        )
    )


def delegated(org, actor, source, kind, today=None):
    today = today or datetime.now(UTC).date()
    return (
        actor != source
        and actor in org.member_ids
        and source in org.member_ids
        and any(
            not row.cancelled_at
            and row.delegate_id == actor
            and kind in row.kinds
            and row.start_date <= today <= row.end_date
            for row in store.workspace_records(
                "company_delegations", organization_id=org.id, user_id=source
            )
        )
    )


def review_business(org, record, actor, kind):
    if (
        actor == record.user_id
        or actor not in org.member_ids
        or record.user_id not in org.member_ids
    ):
        return False
    if actor in org.admin_ids or (kind == "expense" and actor in org.finance_ids):
        return True
    source = record.reviewer_id
    return bool(
        source
        and direct_reviewer(org, source, record.user_id, kind)
        and (source == actor or delegated(org, actor, source, kind))
    )


def review_leave(project, request, actor):
    if actor == request.member_id or request.member_id not in project.member_ids:
        return False
    if is_manager_of(project, {"id": str(actor)}, request.member_id):
        return True
    org = store.get_organization(project.organization_id) if project.organization_id else None
    if not org or request.member_id not in org.member_ids:
        return False
    sources = [
        person
        for person in project.member_ids
        if is_manager_of(project, {"id": str(person)}, request.member_id)
    ]
    return any(delegated(org, actor, source, "leave") for source in sources)


def expense_issues(org, record):
    config = policy(org)
    # A submitted claim carries the rules that were in effect when it was sent.
    if record.policy_snapshot and record.status not in ("draft", "returned"):
        config = Policy.model_validate(record.policy_snapshot)
    issues = []
    if config.expense_enabled:
        if record.currency not in config.currencies:
            issues.append("Choose a currency allowed by company policy")
        for limit in config.expense_limits:
            if (limit.currency, limit.category) == (
                record.currency,
                record.category,
            ) and record.amount > limit.amount:
                issues.append(
                    f"{record.category.title()} limit is {limit.currency} {limit.amount:.2f}"
                )
        if config.cost_centre_required and not record.cost_centre:
            issues.append("Choose a cost centre")
        if record.cost_centre and record.cost_centre not in config.cost_centres:
            issues.append("Choose a current company cost centre")
    required = config.receipt_required if config.expense_enabled else True
    exception = (
        config.expense_enabled
        and config.allow_receipt_exception
        and len(record.receipt_exception.strip()) >= 10
    )
    if required and not record.receipt_id and not exception:
        issues.append(
            "Attach a receipt, or use a permitted exception with an explanation "
            "of at least 10 characters"
        )
    return issues


def expense_warnings(org, record):
    issues = []
    if record.receipt_id:
        receipts = store.workspace_records(
            "expense_receipts", id=record.receipt_id, organization_id=org.id
        )
        if receipts:
            duplicate = any(
                row.record_id != record.id and row.digest == receipts[0].digest
                for row in store.workspace_records("expense_receipts", organization_id=org.id)
            )
            if duplicate:
                issues.append(
                    "This receipt appears on another company claim; the approver must "
                    "document a duplicate-receipt review"
                )
    return issues


def workdays(org, start, end):
    holidays = [
        row
        for row in store.workspace_records("organization_time_off", organization_id=org.id)
        if not row.cancelled_at and row.member_ids is None
    ]
    day = start
    while day <= end:
        if day.weekday() < 5 and not any(
            not row.half_day and row.start_date <= day <= row.end_date for row in holidays
        ):
            yield day
        day += timedelta(days=1)


def working_weight(org, day):
    return (
        Decimal("0.5")
        if any(
            row.half_day
            and not row.cancelled_at
            and row.member_ids is None
            and row.start_date <= day <= row.end_date
            for row in store.workspace_records("organization_time_off", organization_id=org.id)
        )
        else Decimal(1)
    )


def leave_balance(org, actor, year, exclude=None, asof=None):
    config, profile = policy(org), employee(org, actor)
    now = asof or datetime.now(UTC).date()
    allowance = (
        profile.leave_allowance if profile.leave_allowance is not None else config.annual_leave_days
    )
    entitlement = allowance
    if config.leave_accrual == "monthly_completed":
        last = 12 if year < now.year else now.month - 1 if year == now.year else 0
        first = (
            max(1, profile.start_date.month)
            if profile.start_date and profile.start_date.year == year
            else 1
        )
        if profile.start_date and profile.start_date.year > year:
            last = 0
        entitlement = (allowance * max(0, last - first + 1) / 12).quantize(Decimal("0.01"))
    elif profile.start_date and profile.start_date.year > year:
        entitlement = Decimal(0)
    approved, pending = {}, {}
    for project in store.get_organization_projects(org.id):
        for row in store.get_project_leave_requests(project.id):
            if (
                row.id == exclude
                or row.member_id != actor
                or row.status not in ("pending", "approved")
            ):
                continue
            first, last = (
                max(row.start_date, date(year, 1, 1)),
                min(row.end_date, date(year, 12, 31)),
            )
            target = approved if row.status == "approved" else pending
            for day in workdays(org, first, last):
                target[day] = max(
                    target.get(day, Decimal(0)),
                    min(working_weight(org, day), Decimal("0.5") if row.half_day else Decimal(1)),
                )
    used = sum(approved.values(), Decimal(0))
    reserved = sum((value for day, value in pending.items() if day not in approved), Decimal(0))
    return dict(
        enabled=config.leave_enabled,
        year=year,
        allowance=allowance,
        accrued=entitlement,
        used=used,
        pending=reserved,
        remaining=entitlement - used,
        available=entitlement - used - reserved,
        accrual=config.leave_accrual,
        asof=now,
    )


def validate_leave(org, request, exclude=None):
    if (request.end_date - request.start_date).days > 365:
        raise HTTPException(422, "Request at most one year of leave at once")
    # No duplicate reservations in different workspaces. Exact day/range overlaps
    # are rejected even without a configured allowance; two half-day slots are
    # not supported until AM/PM selection exists.
    for project in store.get_organization_projects(org.id):
        for other in store.get_project_leave_requests(project.id):
            if (
                other.id != exclude
                and other.member_id == request.member_id
                and other.status in ("pending", "approved")
                and other.start_date <= request.end_date
                and request.start_date <= other.end_date
            ):
                raise HTTPException(
                    409, "You already have pending or approved leave on these dates"
                )
    if not policy(org).leave_enabled:
        return
    for year in range(request.start_date.year, request.end_date.year + 1):
        amount = sum(
            min(working_weight(org, day), Decimal("0.5") if request.half_day else Decimal(1))
            for day in workdays(
                org,
                max(request.start_date, date(year, 1, 1)),
                min(request.end_date, date(year, 12, 31)),
            )
        )
        if amount > leave_balance(org, request.member_id, year, exclude=exclude)["available"]:
            raise HTTPException(
                422,
                f"Insufficient available leave for {year}; ask your manager or admin "
                "to review the allowance",
            )
