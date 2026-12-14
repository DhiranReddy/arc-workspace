"""Company hub: policy, delegated approvals and explicit people lifecycle."""

import hashlib
import json
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from .. import emailer, ratelimit
from ..calculations import day_label
from ..company import (
    employee,
    leave_balance,
    policy,
    public_name,
    review_business,
    review_leave,
)
from ..company_models import (
    ChecklistChange,
    CompanyInvitation,
    CompanyInvitationCreate,
    CompanyOperation,
    Delegation,
    DelegationCreate,
    EmployeeChange,
    FinanceChange,
    Offboard,
    Policy,
    PolicyChange,
)
from ..dependencies import current_user, is_manager_of, no_guest
from ..models import WorkStatus
from ..store import store
from .access import organization_for
from .business import check_version, fresh_user, require_week

router = APIRouter(tags=["company hub"])


def readiness():
    from ..config import settings

    restricted, database = False, "memory"
    if hasattr(store, "connection"):
        database = "postgresql"
        with store.connection() as connection:
            superuser, owner = connection.execute(
                "SELECT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user), "
                "current_user = pg_get_userbyid(relowner) FROM pg_class "
                "WHERE oid='public.arc_audit_log'::regclass"
            ).fetchone()
            restricted = not superuser and not owner and not settings.database_auto_migrate
    elif hasattr(store, "client"):
        database = "mongodb"
        try:
            status = store.database.command("connectionStatus")
            roles = {r["role"] for r in status["authInfo"]["authenticatedUserRoles"]}
            # Read/write is what the app needs; anything administrative is not.
            restricted = bool(roles) and roles <= {
                "read",
                "readWrite",
                "readAnyDatabase",
                "readWriteAnyDatabase",
            }
        except Exception:
            restricted = False
    return dict(
        database=database,
        database_runtime_restricted=restricted,
        sign_in_providers=[
            name
            for name in ("google", "github")
            if getattr(settings, f"{name}_client_id") and getattr(settings, f"{name}_client_secret")
        ],
        https_configured=settings.public_url.startswith("https://"),
        receipt_scanning_configured=bool(
            settings.receipt_uploads_enabled
            and settings.receipt_scan_host
            and settings.receipt_scan_required
        ),
        receipt_uploads_enabled=settings.receipt_uploads_enabled,
        company_sso_available=False,
        backup_and_restore_review=(
            "Operator must configure off-site destination, "
            "key retention, schedule and rehearse restoration"
        ),
    )


def write(org_id, user, payload, action, callback, admin=False, subject=None):
    fingerprint = hashlib.sha256(
        json.dumps(payload.model_dump(mode="json"), sort_keys=True).encode()
    ).hexdigest()

    def apply():
        org = organization_for(org_id, fresh_user(user), admin=admin)
        actor = UUID(user["id"])
        rows = store.workspace_records("company_operations", id=payload.operation_id)
        if rows:
            row = rows[0]
            if (row.organization_id, row.actor_id, row.action, row.fingerprint) != (
                org.id,
                actor,
                action,
                fingerprint,
            ):
                raise HTTPException(409, "This operation ID has already been used")
            return row.result
        result = callback(org, actor)
        result = result.model_dump(mode="json") if hasattr(result, "model_dump") else result
        store.save_workspace_record(
            "company_operations",
            CompanyOperation(
                id=payload.operation_id,
                organization_id=org.id,
                actor_id=actor,
                user_id=subject,
                action=action,
                fingerprint=fingerprint,
                result=result,
            ),
        )
        return result

    return store.atomic(apply)


def queue(org, actor):
    now, config = datetime.now(UTC), policy(org)
    found = []
    for kind, collection in (("sheet", "time_sheets"), ("expense", "expense_claims")):
        for row in store.workspace_records(collection, organization_id=org.id, status="submitted"):
            if not review_business(org, row, actor, kind):
                continue
            age = max(0, (now - row.updated_at).days)
            found.append(
                dict(
                    id=row.id,
                    kind=kind,
                    user_id=row.user_id,
                    name=public_name(row.user_id),
                    version=row.version,
                    age_days=age,
                    overdue=age >= config.approval_overdue_days,
                    week=row.week
                    if kind == "sheet"
                    else row.expense_date - timedelta(days=row.expense_date.weekday()),
                    title=f"Week of {row.week}" if kind == "sheet" else row.title,
                    summary=f"{sum(e.minutes for e in row.entries) / 60:.2f} hours"
                    if kind == "sheet"
                    else f"{row.currency} {row.amount:.2f}",
                    delegated=row.reviewer_id != actor
                    and actor not in org.admin_ids
                    and not (kind == "expense" and actor in org.finance_ids),
                )
            )
    for project in store.get_organization_projects(org.id):
        for row in store.get_project_leave_requests(project.id):
            if row.status != "pending" or not review_leave(project, row, actor):
                continue
            age = max(0, (now - row.created_at).days)
            away = set()
            for holiday in store.get_project_holidays(project):
                if holiday.start_date <= row.end_date and row.start_date <= holiday.end_date:
                    away.update(
                        project.member_ids if holiday.member_id is None else [holiday.member_id]
                    )
            found.append(
                dict(
                    id=row.id,
                    kind="leave",
                    user_id=row.member_id,
                    name=public_name(row.member_id),
                    project_id=project.id,
                    title=f"Leave · {day_label(row.start_date)} – {day_label(row.end_date)}",
                    summary=row.reason,
                    age_days=age,
                    overdue=age >= config.approval_overdue_days,
                    delegated=not is_manager_of(project, {"id": str(actor)}, row.member_id),
                    coverage=dict(
                        team_size=len(project.member_ids),
                        already_away=len(away.intersection(project.member_ids)),
                        away_with_request=len(
                            (away | {row.member_id}).intersection(project.member_ids)
                        ),
                    ),
                )
            )
    return sorted(found, key=lambda row: (-row["age_days"], str(row["id"])))


@router.get("/organizations/{org_id}/company")
def hub(
    org_id: UUID,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user=Depends(current_user),
):
    org = organization_for(org_id, user)
    actor = UUID(user["id"])
    admin = actor in org.admin_ids
    response.headers["Cache-Control"] = "no-store"
    approvals = queue(org, actor)
    delegations = [
        row
        for row in store.workspace_records("company_delegations", organization_id=org.id)
        if admin or actor in (row.user_id, row.delegate_id)
    ]
    people = (
        [
            dict(
                **employee(org, person).model_dump(),
                name=public_name(person),
                finance=person in org.finance_ids,
                admin=person in org.admin_ids,
            )
            for person in org.member_ids
        ]
        if admin
        else []
    )
    offboarded = (
        [
            dict(**row.model_dump(), name=public_name(row.user_id))
            for row in store.workspace_records(
                "company_employees", organization_id=org.id, status="offboarded"
            )
        ]
        if admin
        else []
    )
    invitations = (
        store.workspace_records("company_invitations", organization_id=org.id) if admin else []
    )

    def page(rows, key):
        response.headers[f"X-{key.replace('_', '-')}-Total-Count"] = str(len(rows))
        return rows[offset : offset + limit]

    return dict(
        organization_id=org.id,
        name=org.name,
        admin=admin,
        finance=actor in org.finance_ids,
        readiness=readiness() if admin else None,
        policy=policy(org),
        employee=employee(org, actor),
        approvals=page(approvals, "approvals"),
        leave_balance=leave_balance(org, actor, datetime.now(UTC).year),
        delegations=page(delegations, "delegations"),
        delegation_targets=[
            dict(id=person, name=public_name(person))
            for person in org.member_ids
            if person != actor
        ],
        people=page(people, "people"),
        offboarded=page(offboarded, "offboarded"),
        invitations=page(invitations, "invitations"),
    )


@router.put("/organizations/{org_id}/members/{person_id}/finance")
def finance_role(org_id: UUID, person_id: UUID, payload: FinanceChange, user=Depends(current_user)):
    def apply():
        org = organization_for(org_id, fresh_user(user), admin=True)
        if person_id not in org.member_ids:
            raise HTTPException(404, "Employee not found")
        if str(person_id) == user["id"] and payload.finance and person_id not in org.finance_ids:
            raise HTTPException(403, "Another admin must grant your finance role")
        org.finance_ids = [p for p in org.finance_ids if p != person_id]
        if payload.finance:
            org.finance_ids.append(person_id)
        store.save_organization(org)
        return dict(user_id=person_id, finance=payload.finance)

    return store.atomic(apply)


@router.put("/organizations/{org_id}/company-policy")
def update_policy(org_id: UUID, payload: PolicyChange, user=Depends(current_user)):
    if payload.timesheet_reminders and not payload.timesheet_enabled:
        raise HTTPException(
            422, "Enable weekly time entry before turning on missing-timesheet reminders"
        )

    def apply(org, actor):
        current = policy(org)
        check_version(current, payload.expected_version)
        return store.save_workspace_record(
            "company_policies",
            Policy(
                id=org.id,
                organization_id=org.id,
                version=current.version + 1,
                **payload.model_dump(exclude={"operation_id", "expected_version"}),
            ),
        )

    return write(org_id, user, payload, "policy", apply, admin=True)


@router.put("/organizations/{org_id}/employees/{person_id}")
def change_employee(
    org_id: UUID, person_id: UUID, payload: EmployeeChange, user=Depends(current_user)
):
    def apply(org, actor):
        if person_id not in org.member_ids:
            raise HTTPException(404, "Employee not found")
        profile = employee(org, person_id)
        check_version(profile, payload.expected_version)
        for key, value in payload.model_dump(exclude={"operation_id", "expected_version"}).items():
            setattr(profile, key, value)
        profile.version += 1
        return store.save_workspace_record("company_employees", profile)

    return write(
        org_id, user, payload, f"employee:{person_id}", apply, admin=True, subject=person_id
    )


@router.put("/organizations/{org_id}/onboarding")
def checklist(org_id: UUID, payload: ChecklistChange, user=Depends(current_user)):
    actor = UUID(user["id"])

    def apply(org, actor):
        profile = employee(org, actor)
        check_version(profile, payload.expected_version)
        profile.completed_tasks = list(dict.fromkeys(payload.completed_tasks))
        profile.version += 1
        return store.save_workspace_record("company_employees", profile)

    return write(org_id, user, payload, "onboarding", apply, subject=actor)


@router.get("/organizations/{org_id}/leave-balance")
def balance(
    org_id: UUID,
    response: Response,
    year: int = Query(ge=2020, le=2100),
    user_id: UUID | None = None,
    user=Depends(current_user),
):
    org = organization_for(org_id, user)
    actor, subject = UUID(user["id"]), user_id or UUID(user["id"])
    if subject not in org.member_ids or (
        subject != actor
        and actor not in org.admin_ids
        and not any(
            is_manager_of(p, user, subject) for p in store.get_organization_projects(org.id)
        )
    ):
        raise HTTPException(404, "Leave balance not found")
    response.headers["Cache-Control"] = "no-store"
    return leave_balance(org, subject, year)


@router.post("/organizations/{org_id}/delegations", status_code=201)
def delegate(org_id: UUID, payload: DelegationCreate, user=Depends(current_user)):
    def apply():
        org = organization_for(org_id, fresh_user(user))
        actor = UUID(user["id"])
        if payload.delegate_id == actor or payload.delegate_id not in org.member_ids:
            raise HTTPException(422, "Choose another current organization member")
        if payload.start_date < datetime.now(UTC).date():
            raise HTTPException(422, "Delegation begins today or later (UTC)")
        rows = store.workspace_records("company_delegations", id=payload.id)
        if rows:
            row = rows[0]
            if (
                row.organization_id != org.id
                or row.user_id != actor
                or row.model_dump(include=set(DelegationCreate.model_fields))
                != payload.model_dump()
                or row.cancelled_at
            ):
                raise HTTPException(409, "This delegation ID has already been used")
            return row
        # Delegation never grants finance payout access or chains delegated rights.
        can_manage = actor in org.admin_ids or any(
            p.manager_ids and actor in p.manager_ids
            for p in store.get_organization_projects(org.id)
        )
        if not can_manage and not (actor in org.finance_ids and payload.kinds == ["expense"]):
            raise HTTPException(403, "Delegate only approval responsibilities you hold")
        return store.save_workspace_record(
            "company_delegations",
            Delegation(organization_id=org.id, user_id=actor, **payload.model_dump()),
        )

    return store.atomic(apply)


@router.delete("/organizations/{org_id}/delegations/{record_id}", status_code=204)
def cancel_delegation(org_id: UUID, record_id: UUID, user=Depends(current_user)):
    def apply():
        org = organization_for(org_id, fresh_user(user))
        rows = store.workspace_records("company_delegations", id=record_id, organization_id=org.id)
        if not rows or (
            str(rows[0].user_id) != user["id"] and UUID(user["id"]) not in org.admin_ids
        ):
            raise HTTPException(404, "Delegation not found")
        row = rows[0]
        if not row.cancelled_at:
            row.cancelled_at = datetime.now(UTC)
            store.save_workspace_record("company_delegations", row)

    store.atomic(apply)


@router.post("/organizations/{org_id}/company-invitations", status_code=201)
def invite(org_id: UUID, payload: CompanyInvitationCreate, user=Depends(no_guest)):
    def apply():
        fresh = fresh_user(user)
        org = organization_for(org_id, fresh, admin=True)
        rows = store.workspace_records("company_invitations", id=payload.id)
        if rows:
            row = rows[0]
            if (
                row.organization_id != org.id
                or str(row.invited_by) != user["id"]
                or row.email != payload.email
            ):
                raise HTTPException(409, "This invitation ID has already been used")
            return row
        existing = store.find_user_by_email(payload.email)
        if existing and UUID(existing["id"]) in org.member_ids:
            raise HTTPException(409, "This person already belongs to the organization")
        now = datetime.now(UTC)
        for row in store.workspace_records(
            "company_invitations", organization_id=org.id, email=payload.email
        ):
            if row.status == "pending":
                if row.expires_at > now:
                    return row
                row.status = "expired"
                store.save_workspace_record("company_invitations", row)
        ratelimit.company_invitation(str(org.id), fresh["id"])
        return store.save_workspace_record(
            "company_invitations",
            CompanyInvitation(
                organization_id=org.id,
                invited_by=UUID(user["id"]),
                expires_at=now + timedelta(days=7),
                **payload.model_dump(),
            ),
        )

    return store.atomic(apply)


@router.get("/company-invitations")
def my_invitations(
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user=Depends(current_user),
):
    response.headers["Cache-Control"] = "no-store"
    invitations = [
        dict(
            id=row.id, organization_id=row.organization_id, name=org.name, expires_at=row.expires_at
        )
        for row in store.workspace_records("company_invitations", email=user["email"].lower())
        if row.status == "pending"
        and row.expires_at > datetime.now(UTC)
        and (org := store.get_organization(row.organization_id))
    ]
    response.headers["X-Total-Count"] = str(len(invitations))
    return invitations[offset : offset + limit]


@router.post("/company-invitations/{record_id}/accept")
def accept(record_id: UUID, user=Depends(current_user)):
    def apply():
        fresh = fresh_user(user)
        rows = store.workspace_records("company_invitations", id=record_id)
        row = rows[0] if rows else None
        org = store.get_organization(row.organization_id) if row else None
        if not row or not org or row.email != fresh["email"].lower():
            raise HTTPException(404, "Invitation not found")
        actor = UUID(user["id"])
        if row.status == "accepted" and actor in org.member_ids:
            return dict(id=org.id, name=org.name)
        if row.status != "pending" or row.expires_at <= datetime.now(UTC):
            raise HTTPException(
                410, "Invitation expired or no longer active; ask for a new invitation"
            )
        if emailer.delivers() and not fresh.get("email_verified"):
            raise HTTPException(403, "Confirm your email before joining a company")
        if actor not in org.member_ids:
            org.member_ids.append(actor)
            store.save_organization(org)
        row.status = "accepted"
        store.save_workspace_record("company_invitations", row)
        profile = employee(org, actor)
        profile.status, profile.offboarded_at, profile.offboarding_tasks = "active", None, []
        profile.version += 1
        store.save_workspace_record("company_employees", profile)
        return dict(id=org.id, name=org.name)

    return store.atomic(apply)


@router.delete("/organizations/{org_id}/company-invitations/{record_id}", status_code=204)
def cancel_invitation(org_id: UUID, record_id: UUID, user=Depends(current_user)):
    def apply():
        org = organization_for(org_id, fresh_user(user), admin=True)
        rows = store.workspace_records("company_invitations", id=record_id, organization_id=org.id)
        if not rows:
            raise HTTPException(404, "Invitation not found")
        row = rows[0]
        if row.status == "accepted":
            raise HTTPException(409, "Offboard an accepted member instead")
        row.status = "cancelled"
        store.save_workspace_record("company_invitations", row)

    store.atomic(apply)


@router.post("/organizations/{org_id}/employees/{person_id}/offboard")
def offboard(org_id: UUID, person_id: UUID, payload: Offboard, user=Depends(current_user)):
    def apply(org, actor):
        if person_id not in org.member_ids:
            raise HTTPException(404, "Employee not found")
        if person_id in (actor, org.owner_id):
            raise HTTPException(
                409,
                "Another administrator must offboard you; transfer organization ownership first",
            )
        if payload.confirm_name != public_name(person_id) or set(payload.completed_tasks) != {
            "handover",
            "equipment",
            "external_access",
            "approvals",
        }:
            raise HTTPException(
                422, "Complete the handover checklist and confirm the employee's exact name"
            )
        projects = store.get_organization_projects(org.id)
        if any(p.owner_id == person_id for p in projects):
            raise HTTPException(
                409, "Transfer this employee's workspace ownership before offboarding"
            )
        replacement = payload.replacement_id
        if replacement and (replacement == person_id or replacement not in org.member_ids):
            raise HTTPException(422, "Choose a different current organization member")
        profile = employee(org, person_id)
        check_version(profile, payload.expected_version)
        for project in projects:
            if person_id in project.reporting_lines.values() and (
                not replacement
                or replacement not in project.manager_ids
                or replacement not in project.member_ids
            ):
                raise HTTPException(
                    409,
                    "Choose an existing manager in every affected workspace "
                    "to take over direct reports",
                )
        from ..business_models import BusinessDecision

        for kind in ("time_sheets", "expense_claims"):
            for row in store.workspace_records(kind, organization_id=org.id, status="submitted"):
                if row.user_id == person_id:
                    row.status, row.review_comment = (
                        "returned",
                        "Company access ended; retained for administrator reconciliation",
                    )
                elif row.reviewer_id == person_id:
                    from ..company import direct_reviewer

                    if not replacement or not direct_reviewer(
                        org,
                        replacement,
                        row.user_id,
                        "sheet" if kind == "time_sheets" else "expense",
                    ):
                        raise HTTPException(
                            409, "Choose an eligible replacement for every pending approval"
                        )
                    row.reviewer_id = replacement
                else:
                    continue
                row.version += 1
                store.save_workspace_record(kind, row)
                store.save_workspace_record(
                    "business_decisions",
                    BusinessDecision(
                        id=uuid4(),
                        organization_id=org.id,
                        actor_id=actor,
                        user_id=row.user_id,
                        record_id=row.id,
                        action="offboarding_reassigned"
                        if row.user_id != person_id
                        else "offboarding_returned",
                    ),
                )
        for project in projects:
            account = store.get_user(person_id)
            for invitation in store.get_project_invitations(project.id):
                if (
                    account
                    and invitation.email == account["email"]
                    and invitation.status == "pending"
                ):
                    invitation.status = "cancelled"
                    store.save_invitation(invitation)
            if person_id not in project.member_ids:
                continue
            project.member_ids = [p for p in project.member_ids if p != person_id]
            project.lead_ids = [p for p in project.lead_ids if p != person_id]
            project.manager_ids = [p for p in project.manager_ids if p != person_id]
            project.reporting_lines = {
                p: replacement if manager == person_id else manager
                for p, manager in project.reporting_lines.items()
                if p != str(person_id)
            }
            for story in store.get_project_issues_by_id(project.id):
                if story.assignee_id == person_id and story.status is not WorkStatus.DONE:
                    story.assignee_id = None
                    story.version += 1
                    store.save_issue(story)
            for request in store.get_project_leave_requests(project.id):
                if request.member_id == person_id and request.status == "pending":
                    request.status = "cancelled"
                    store.save_leave_request(request)
            account = store.get_user(person_id)
            for invitation in store.get_project_invitations(project.id):
                if (
                    account
                    and invitation.email == account["email"]
                    and invitation.status == "pending"
                ):
                    invitation.status = "cancelled"
                    store.save_invitation(invitation)
            store.save_project(project)
        for event in store.get_organization_events(org.id):
            if person_id in event.invited_ids and event.ends_at > datetime.now(UTC):
                event.responses[str(person_id)] = "declined"
                store.save_organization_event(event)
        for row in store.workspace_records("company_delegations", organization_id=org.id):
            if person_id in (row.user_id, row.delegate_id) and not row.cancelled_at:
                row.cancelled_at = datetime.now(UTC)
                store.save_workspace_record("company_delegations", row)
        account = store.get_user(person_id)
        if account:
            for row in store.workspace_records(
                "company_invitations", organization_id=org.id, email=account["email"]
            ):
                if row.status == "pending":
                    row.status = "cancelled"
                    store.save_workspace_record("company_invitations", row)
            account["token_version"] = str(int(account.get("token_version", "1")) + 1)
            store.add_user(account)
            store.delete_where("sessions", user_id=person_id)
        timer = store.get_timer(person_id)
        if timer and timer.project_id in {project.id for project in projects}:
            timer.banked = timer.elapsed(datetime.now(UTC))
            timer.started_at = None
            timer.version += 1
            store.save_timer(timer)
        org.member_ids = [p for p in org.member_ids if p != person_id]
        org.admin_ids = [p for p in org.admin_ids if p != person_id]
        org.finance_ids = [p for p in org.finance_ids if p != person_id]
        store.save_organization(org)
        profile.status, profile.offboarded_at, profile.offboarding_tasks = (
            "offboarded",
            datetime.now(UTC),
            payload.completed_tasks,
        )
        profile.version += 1
        store.save_workspace_record("company_employees", profile)
        return dict(user_id=str(person_id), status="offboarded", version=profile.version)

    return write(
        org_id, user, payload, f"offboard:{person_id}", apply, admin=True, subject=person_id
    )


@router.get("/organizations/{org_id}/time-preview")
def time_preview(
    org_id: UUID, week: date, response: Response, timezone: str = "UTC", user=Depends(current_user)
):
    org = organization_for(org_id, user)
    require_week(week)
    try:
        zone = ZoneInfo(timezone)
    except (ValueError, KeyError) as error:
        raise HTTPException(422, "Choose an IANA timezone") from error
    response.headers["Cache-Control"] = "no-store"
    actor, entries = UUID(user["id"]), []
    used = {
        entry.source_log_id
        for row in store.workspace_records("time_sheets", organization_id=org.id, user_id=actor)
        for entry in row.entries
        if entry.source_log_id
    }
    for project in store.get_organization_projects(org.id):
        if actor not in project.member_ids:
            continue
        for log in store.get_project_work_logs(project):
            day = log.logged_at.astimezone(zone).date()
            # Only stopped timer logs, not manual sprint logs or an active timer.
            if (
                log.member_id == actor
                and log.issue_id
                and log.id not in used
                and week <= day <= week + timedelta(days=6)
                and log.hours_worked > 0
            ):
                entries.append(
                    dict(
                        day=day,
                        minutes=max(1, round(log.hours_worked * 60)),
                        project_id=project.id,
                        note=log.title,
                        source_log_id=log.id,
                    )
                )
    return dict(
        entries=entries[:70],
        truncated=len(entries) > 70,
        note=(
            "Stopped timer logs are assigned to the day they were logged. "
            "Review midnight-spanning runs and totals before saving. "
            "This preview does not write or submit anything."
        ),
    )
