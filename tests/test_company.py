"""Company policy, least-privilege finance, delegation and lifecycle regressions."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

from app import emailer, ratelimit
from app.company import employee, leave_balance
from app.company_models import CompanyInvitation, Policy
from app.models import Sprint, WorkEntry, WorkLog
from app.store import store
from tests.test_business import command, enable_timesheets, expense, sheet, submit, week
from tests.test_organization import organization as organization


def configure(client, org, headers, **changes):
    previous = client.get(f"/organizations/{org.id}/company", headers=headers).json()["policy"]
    payload = {
        key: value
        for key, value in previous.items()
        if key not in ("id", "organization_id", "version", "updated_at")
    }
    response = client.put(
        f"/organizations/{org.id}/company-policy",
        headers=headers,
        json={**payload, **command(previous["version"]), **changes},
    )
    assert response.status_code == 200, response.text
    return response.json()


def manager(project, ids):
    project.manager_ids = [ids["lead"]]
    project.reporting_lines = {str(ids["member"]): ids["lead"]}
    store.save_project(project)


def test_finance_is_not_admin_manager_or_timesheet_reviewer(organization):
    client, org, _, _, ids, headers = organization
    base = f"/organizations/{org.id}"
    assert (
        client.put(
            base + f"/members/{ids['lead']}/finance",
            headers=headers["member"],
            json={"finance": True},
        ).status_code
        == 403
    )
    granted = client.put(
        base + f"/members/{ids['lead']}/finance", headers=headers["admin"], json={"finance": True}
    )
    assert granted.status_code == 200
    hub = client.get(base + "/company", headers=headers["lead"]).json()
    assert hub["finance"] and not hub["admin"] and hub["people"] == []
    assert client.get(base + "/dashboard", headers=headers["lead"]).status_code == 403
    assert client.put(
        base + "/company-policy", headers=headers["lead"], json=command()
    ).status_code in (403, 422)
    saved = sheet(client, org, headers["member"]).json()
    assert (
        submit(client, base + "/timesheets", saved, ids["lead"], headers["member"]).status_code
        == 422
    )
    claim = expense(client, org, headers["member"])
    assert (
        client.get(base + f"/expenses/{claim['id']}/receipt", headers=headers["lead"]).status_code
        == 404
    )
    uploaded = client.post(
        base + f"/expenses/{claim['id']}/receipt?expected_version=1",
        headers=headers["member"],
        content=b"%PDF-finance",
    ).json()
    sent = submit(client, base + "/expenses", uploaded, ids["lead"], headers["member"]).json()
    assert (
        client.get(base + f"/expenses/{claim['id']}/receipt", headers=headers["lead"]).status_code
        == 200
    )
    approved = client.post(
        base + f"/expenses/{claim['id']}/decision",
        headers=headers["lead"],
        json=command(sent["version"], action="approve"),
    )
    assert approved.status_code == 200
    paid = client.post(
        base + f"/expenses/{claim['id']}/decision",
        headers=headers["lead"],
        json=command(
            approved.json()["version"], action="record_paid", payment_reference="Outside-Arc"
        ),
    )
    assert paid.status_code == 200 and paid.json()["status"] == "paid"
    assert client.get(base + "/expenses-export", headers=headers["lead"]).status_code == 200
    assert (
        client.get(base + f"/timesheets-export?week={week()}", headers=headers["lead"]).status_code
        == 403
    )
    client.put(
        base + f"/members/{ids['lead']}/finance", headers=headers["admin"], json={"finance": False}
    )
    assert (
        client.get(base + f"/expenses/{claim['id']}/receipt", headers=headers["lead"]).status_code
        == 404
    )


def test_policy_limits_exceptions_currency_and_snapshot(organization):
    client, org, _, _, ids, headers = organization
    config = configure(
        client,
        org,
        headers["admin"],
        expense_enabled=True,
        currencies=["INR"],
        expense_limits=[{"currency": "INR", "category": "travel", "amount": "20.00"}],
        cost_centres=["Engineering"],
        cost_centre_required=True,
        allow_receipt_exception=True,
    )
    claim = expense(client, org, headers["member"])
    path = f"/organizations/{org.id}/expenses/{claim['id']}"
    assert (
        submit(
            client, f"/organizations/{org.id}/expenses", claim, ids["admin"], headers["member"]
        ).status_code
        == 422
    )
    payload = {
        key: claim[key]
        for key in (
            "id",
            "title",
            "expense_date",
            "amount",
            "currency",
            "category",
            "note",
            "timezone",
        )
    }
    fixed = client.put(
        path,
        headers=headers["member"],
        json={
            **payload,
            **command(1),
            "amount": "19.50",
            "cost_centre": "Engineering",
            "receipt_exception": "Receipt lost during customer travel",
        },
    ).json()
    sent = submit(
        client, f"/organizations/{org.id}/expenses", fixed, ids["admin"], headers["member"]
    )
    assert sent.status_code == 200, sent.text
    assert sent.json()["policy_snapshot"]["version"] == config["version"]
    configure(
        client,
        org,
        headers["admin"],
        expense_limits=[{"currency": "INR", "category": "travel", "amount": "1.00"}],
    )
    approved = client.post(
        path + "/decision",
        headers=headers["admin"],
        json=command(sent.json()["version"], action="approve"),
    )
    assert approved.status_code == 200
    assert approved.json()["policy_snapshot"]["expense_limits"][0]["amount"] == "20.00"


def test_policy_cas_receipt_retry_and_rollback(organization, monkeypatch):
    client, org, _, _, _, headers = organization
    body = command(annual_leave_days="12", leave_enabled=True)
    path = f"/organizations/{org.id}/company-policy"
    first = client.put(path, headers=headers["admin"], json=body)
    assert first.status_code == 200
    assert client.put(path, headers=headers["admin"], json=body).json() == first.json()
    assert (
        client.put(
            path, headers=headers["admin"], json={**body, "annual_leave_days": "13"}
        ).status_code
        == 409
    )
    assert client.put(path, headers=headers["admin"], json=command(0)).status_code == 409
    save = store.save_workspace_record

    def fail(collection, row):
        if collection == "company_operations":
            raise RuntimeError("DB failed")
        return save(collection, row)

    monkeypatch.setattr(store, "save_workspace_record", fail)
    failed = client.put(path, headers=headers["admin"], json=command(1, annual_leave_days="15"))
    assert failed.status_code == 500
    assert failed.json() == {"detail": "Internal server error", "outcome": "unknown"}
    assert failed.headers.get("x-request-id")
    assert store.workspace_records("company_policies")[0].annual_leave_days == Decimal("12")


def test_duplicate_receipt_requires_documented_approval(organization):
    client, org, _, _, ids, headers = organization
    claims = [expense(client, org, headers["member"]) for _ in range(2)]
    base = f"/organizations/{org.id}/expenses"
    for claim in claims:
        updated = client.post(
            base + f"/{claim['id']}/receipt?expected_version=1",
            headers=headers["member"],
            content=b"%PDF-same",
        ).json()
        sent = submit(client, base, updated, ids["admin"], headers["member"])
        assert sent.status_code == 200
    sent = sent.json()
    data = client.get(
        f"/organizations/{org.id}/operations?week={week()}", headers=headers["admin"]
    ).json()
    assert all(row["warnings"] for row in data["expenses"])
    path = base + f"/{sent['id']}/decision"
    assert (
        client.post(
            path, headers=headers["admin"], json=command(sent["version"], action="approve")
        ).status_code
        == 422
    )
    assert (
        client.post(
            path,
            headers=headers["admin"],
            json=command(
                sent["version"],
                action="approve",
                comment="Checked with employee; split business receipt",
            ),
        ).status_code
        == 200
    )


def test_delegation_is_bounded_non_chained_current_and_not_self_approval(organization):
    client, org, project, _, ids, headers = organization
    manager(project, ids)
    saved = sheet(client, org, headers["member"]).json()
    base = f"/organizations/{org.id}"
    sent = submit(client, base + "/timesheets", saved, ids["lead"], headers["member"]).json()
    today = str(datetime.now(UTC).date())
    body = {
        "id": str(uuid4()),
        "delegate_id": str(ids["admin"]),
        "start_date": today,
        "end_date": today,
        "kinds": ["sheet", "leave"],
    }
    granted = client.post(base + "/delegations", headers=headers["lead"], json=body)
    assert granted.status_code == 201, granted.text
    assert (
        client.post(base + "/delegations", headers=headers["lead"], json=body).json()
        == granted.json()
    )
    assert (
        client.post(
            base + "/delegations",
            headers=headers["member"],
            json={**body, "id": str(uuid4()), "delegate_id": str(ids["lead"])},
        ).status_code
        == 403
    )
    self_cover = client.post(
        base + "/delegations",
        headers=headers["lead"],
        json={**body, "id": str(uuid4()), "delegate_id": str(ids["member"]), "kinds": ["sheet"]},
    )
    assert self_cover.status_code == 201
    own = client.get(base + f"/operations?week={week()}", headers=headers["member"]).json()[
        "sheets"
    ][0]
    assert not own["can_review"]
    assert (
        client.post(
            base + f"/timesheets/{sent['id']}/decision",
            headers=headers["member"],
            json=command(sent["version"], action="approve"),
        ).status_code
        == 403
    )
    assert (
        client.delete(
            base + f"/delegations/{granted.json()['id']}", headers=headers["lead"]
        ).status_code
        == 204
    )
    assert store.workspace_records("company_delegations", id=UUID(granted.json()["id"]))[
        0
    ].cancelled_at


def test_delegated_leave_scopes_and_rechecks_source_manager(organization):
    client, org, project, _, ids, headers = organization
    manager(project, ids)
    configure(client, org, headers["admin"], leave_requests_enabled=True)
    date = str(week())
    request = client.post(
        f"/projects/{project.id}/leave-requests",
        headers=headers["member"],
        json={
            "member_id": str(ids["member"]),
            "start_date": date,
            "end_date": date,
            "reason": "Private appointment",
        },
    ).json()
    base = f"/organizations/{org.id}"
    assert client.get(base + "/company", headers=headers["admin"]).json()["approvals"] == []
    today = str(datetime.now(UTC).date())
    delegation = client.post(
        base + "/delegations",
        headers=headers["lead"],
        json={
            "delegate_id": str(ids["admin"]),
            "start_date": today,
            "end_date": today,
            "kinds": ["leave"],
        },
    )
    assert delegation.status_code == 201
    queued = client.get(base + "/company", headers=headers["admin"]).json()["approvals"]
    assert (
        queued[0]["kind"] == "leave"
        and queued[0]["delegated"]
        and queued[0]["coverage"]["away_with_request"] == 1
    )
    project.manager_ids = []
    project.reporting_lines = {}
    store.save_project(project)
    assert client.get(base + "/company", headers=headers["admin"]).json()["approvals"] == []
    assert (
        client.post(
            f"/projects/{project.id}/leave-requests/{request['id']}/decision",
            headers=headers["admin"],
            json={"decision": "approve"},
        ).status_code
        == 404
    )


def test_employee_leave_requests_stay_disabled_until_policy_is_configured(organization):
    client, _, project, _, ids, headers = organization
    manager(project, ids)

    response = client.post(
        f"/projects/{project.id}/leave-requests",
        headers=headers["member"],
        json={
            "member_id": str(ids["member"]),
            "start_date": str(week()),
            "end_date": str(week()),
            "reason": "Private appointment",
        },
    )

    assert response.status_code == 409
    assert "disabled" in response.json()["detail"]
    assert store.get_project_leave_requests(project.id) == []


def test_disabling_leave_requests_preserves_exact_retry_of_existing_request(organization):
    client, org, project, _, ids, headers = organization
    manager(project, ids)
    configure(client, org, headers["admin"], leave_requests_enabled=True)
    body = {
        "id": str(uuid4()),
        "member_id": str(ids["member"]),
        "start_date": str(week()),
        "end_date": str(week()),
        "reason": "Private appointment",
    }
    path = f"/projects/{project.id}/leave-requests"
    created = client.post(path, headers=headers["member"], json=body)
    configure(client, org, headers["admin"], leave_requests_enabled=False)

    retried = client.post(path, headers=headers["member"], json=body)
    blocked = client.post(path, headers=headers["member"], json={**body, "id": str(uuid4())})

    assert retried.status_code == 201 and retried.json() == created.json()
    assert blocked.status_code == 409


def test_leave_allowances_reservations_accrual_and_duplicate_ranges(organization):
    client, org, project, _, ids, headers = organization
    manager(project, ids)
    configure(
        client,
        org,
        headers["admin"],
        leave_requests_enabled=True,
        leave_enabled=True,
        annual_leave_days="2",
    )
    day = week()
    base = f"/projects/{project.id}/leave-requests"
    body = {
        "id": str(uuid4()),
        "member_id": str(ids["member"]),
        "start_date": str(day),
        "end_date": str(day),
        "half_day": True,
    }
    first = client.post(base, headers=headers["member"], json=body)
    assert first.status_code == 201
    assert client.post(base, headers=headers["member"], json=body).json() == first.json()
    assert (
        client.post(base, headers=headers["member"], json={**body, "id": str(uuid4())}).status_code
        == 409
    )
    balance = leave_balance(org, ids["member"], day.year)
    assert balance["pending"] == Decimal("0.5") and balance["available"] == Decimal("1.5")
    assert (
        client.post(
            base + f"/{first.json()['id']}/decision",
            headers=headers["lead"],
            json={"decision": "approve"},
        ).status_code
        == 200
    )
    assert leave_balance(org, ids["member"], day.year)["used"] == Decimal("0.5")
    assert (
        client.delete(base + f"/{first.json()['id']}", headers=headers["member"]).status_code == 204
    )
    assert leave_balance(org, ids["member"], day.year)["used"] == 0
    profile = employee(org, ids["member"])
    profile.start_date = datetime(day.year, 4, 1).date()
    store.save_workspace_record("company_employees", profile)
    store.save_workspace_record(
        "company_policies",
        Policy(
            id=org.id,
            organization_id=org.id,
            leave_enabled=True,
            annual_leave_days=Decimal("12"),
            leave_accrual="monthly_completed",
        ),
    )
    assert leave_balance(org, ids["member"], day.year, asof=datetime(day.year, 7, 1).date())[
        "accrued"
    ] == Decimal("3")
    assert (
        client.get(
            f"/organizations/{org.id}/leave-balance?year={day.year}&user_id={ids['member']}",
            headers=headers["outsider"],
        ).status_code
        == 404
    )


def test_timesheet_reminders_require_time_entry_to_be_enabled(organization):
    client, org, _, _, _, headers = organization
    current = client.get(f"/organizations/{org.id}/company", headers=headers["admin"]).json()[
        "policy"
    ]
    payload = {
        key: value
        for key, value in current.items()
        if key not in ("id", "organization_id", "version", "updated_at")
    }

    response = client.put(
        f"/organizations/{org.id}/company-policy",
        headers=headers["admin"],
        json={
            **payload,
            **command(current["version"]),
            "timesheet_enabled": False,
            "timesheet_reminders": True,
        },
    )

    assert response.status_code == 422
    assert "Enable weekly time entry" in response.json()["detail"]


def test_company_invites_and_onboarding_need_no_project_and_cannot_escalate(organization):
    client, org, _, _, ids, headers = organization
    path = f"/organizations/{org.id}/company-invitations"
    body = {"id": str(uuid4()), "email": "outsider@example.com"}
    invited = client.post(path, headers=headers["admin"], json=body)
    assert invited.status_code == 201
    assert (
        client.post(path, headers=headers["admin"], json={**body, "admin": True}).status_code == 422
    )
    assert client.get("/company-invitations", headers=headers["member"]).json() == []
    own = client.get("/company-invitations", headers=headers["outsider"]).json()
    assert own[0]["name"] == org.name
    accept = f"/company-invitations/{invited.json()['id']}/accept"
    assert client.post(accept, headers=headers["member"]).status_code == 404
    assert client.post(accept, headers=headers["outsider"]).status_code == 200
    refreshed = store.get_organization(org.id)
    assert (
        ids["outsider"] in refreshed.member_ids
        and ids["outsider"] not in refreshed.admin_ids + refreshed.finance_ids
    )
    hub = client.get(f"/organizations/{org.id}/company", headers=headers["outsider"])
    assert hub.status_code == 200 and hub.json()["people"] == []
    assert not any(p.organization_id == org.id for p in store.get_user_projects(ids["outsider"]))
    profile = hub.json()["employee"]
    saved = client.put(
        f"/organizations/{org.id}/onboarding",
        headers=headers["outsider"],
        json=command(profile["version"], completed_tasks=["profile", "security"]),
    )
    assert saved.status_code == 200 and saved.json()["completed_tasks"] == ["profile", "security"]


def test_company_invitation_requires_verified_email_when_delivery_is_enabled(
    organization, monkeypatch
):
    client, org, _, _, _, headers = organization
    path = f"/organizations/{org.id}/company-invitations"
    invited = client.post(
        path,
        headers=headers["admin"],
        json={"id": str(uuid4()), "email": "outsider@example.com"},
    )
    assert invited.status_code == 201

    monkeypatch.setattr(emailer, "delivers", lambda: True)
    accept = f"/company-invitations/{invited.json()['id']}/accept"

    assert client.post(accept, headers=headers["outsider"]).status_code == 403


def test_company_hub_supports_bounded_pages_and_admin_scoped_totals(organization):
    client, org, _, _, _, headers = organization
    path = f"/organizations/{org.id}/company-invitations"
    for index in range(3):
        created = client.post(
            path,
            headers=headers["admin"],
            json={"id": str(uuid4()), "email": f"company-page-{index}@example.com"},
        )
        assert created.status_code == 201, created.text

    page = client.get(
        f"/organizations/{org.id}/company?offset=1&limit=1",
        headers=headers["admin"],
    )

    assert page.status_code == 200
    assert page.headers["x-invitations-total-count"] == "3"
    assert len(page.json()["invitations"]) == 1
    assert page.headers["x-people-total-count"] == "3"
    assert len(page.json()["people"]) == 1


def test_company_invitation_discovery_supports_bounded_pages(organization):
    client, org, _, _, ids, headers = organization
    created = client.post(
        f"/organizations/{org.id}/company-invitations",
        headers=headers["admin"],
        json={"id": str(uuid4()), "email": "outsider@example.com"},
    )
    assert created.status_code == 201, created.text
    store.save_workspace_record(
        "company_invitations",
        CompanyInvitation(
            organization_id=org.id,
            invited_by=ids["admin"],
            email="outsider@example.com",
            expires_at=datetime.now(UTC) + timedelta(days=7),
        ),
    )

    page = client.get("/company-invitations?offset=1&limit=1", headers=headers["outsider"])

    assert page.status_code == 200
    assert page.headers["x-total-count"] == "2"
    assert len(page.json()) == 1


def test_company_invites_deduplicate_expire_and_have_an_admin_budget(organization, monkeypatch):
    client, org, _, _, _, headers = organization
    path = f"/organizations/{org.id}/company-invitations"
    monkeypatch.setattr(ratelimit, "COMPANY_INVITE_LIMIT", 2)

    first = client.post(
        path, headers=headers["admin"],
        json={"id": str(uuid4()), "email": "DUPLICATE@example.com"},
    )
    duplicate = client.post(
        path, headers=headers["admin"],
        json={"id": str(uuid4()), "email": "duplicate@example.com"},
    )
    second = client.post(
        path, headers=headers["admin"],
        json={"id": str(uuid4()), "email": "second@example.com"},
    )
    blocked = client.post(
        path, headers=headers["admin"],
        json={"id": str(uuid4()), "email": "third@example.com"},
    )

    assert first.json()["id"] == duplicate.json()["id"]
    assert second.status_code == 201
    assert blocked.status_code == 429 and blocked.headers["Retry-After"].isdigit()

    row = store.workspace_records("company_invitations", id=UUID(first.json()["id"]))[0]
    row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    store.save_workspace_record("company_invitations", row)
    ratelimit.reset()
    replacement = client.post(
        path, headers=headers["admin"],
        json={"id": str(uuid4()), "email": "duplicate@example.com"},
    )
    assert replacement.json()["id"] != first.json()["id"]
    assert store.workspace_records("company_invitations", id=row.id)[0].status == "expired"


def test_offboarding_is_transactional_preserves_history_and_revokes_sessions(
    organization, monkeypatch
):
    client, org, project, _, ids, headers = organization
    journal = store.add_work_entries(
        [
            WorkEntry(
                project_id=project.id,
                member_id=ids["member"],
                day=week(),
                text="Private history",
                shared=False,
            )
        ]
    )[0]
    saved = sheet(client, org, headers["member"]).json()
    base = f"/organizations/{org.id}"
    submit(client, base + "/timesheets", saved, ids["admin"], headers["member"])
    payload = command(
        confirm_name="Member",
        completed_tasks=["handover", "equipment", "external_access", "approvals"],
    )
    path = base + f"/employees/{ids['member']}/offboard"
    original = store.save_workspace_record

    def fail(collection, row):
        if collection == "company_operations":
            raise RuntimeError("Unavailable")
        return original(collection, row)

    monkeypatch.setattr(store, "save_workspace_record", fail)
    failed = client.post(path, headers=headers["admin"], json=payload)
    assert failed.status_code == 500
    assert failed.json() == {"detail": "Internal server error", "outcome": "unknown"}
    assert failed.headers.get("x-request-id")
    assert ids["member"] in store.get_organization(org.id).member_ids
    assert store.get_user(ids["member"]).get("token_version", "1") == "1"
    monkeypatch.setattr(store, "save_workspace_record", original)
    result = client.post(path, headers=headers["admin"], json=payload)
    assert result.status_code == 200, result.text
    assert client.post(path, headers=headers["admin"], json=payload).json() == result.json()
    assert ids["member"] not in store.get_organization(org.id).member_ids
    assert ids["member"] not in store.get_project(project.id).member_ids
    assert (
        store.get_member_work_entries(project.id, ids["member"], week(), week())[0].id == journal.id
    )
    assert store.workspace_records("time_sheets")[0].status == "returned"
    assert client.get(base + "/company", headers=headers["member"]).status_code == 401
    assert employee(org, ids["member"]).status == "offboarded"


def test_offboarding_rejects_owner_and_requires_pending_reviewer_handover(organization):
    client, org, project, _, ids, headers = organization
    body = command(
        confirm_name="Lead",
        completed_tasks=["handover", "equipment", "external_access", "approvals"],
    )
    assert (
        client.post(
            f"/organizations/{org.id}/employees/{ids['lead']}/offboard",
            headers=headers["admin"],
            json=body,
        ).status_code
        == 409
    )
    body = command(
        confirm_name="Admin",
        completed_tasks=["handover", "equipment", "external_access", "approvals"],
    )
    assert (
        client.post(
            f"/organizations/{org.id}/employees/{ids['admin']}/offboard",
            headers=headers["admin"],
            json=body,
        ).status_code
        == 409
    )


def test_timer_preview_is_read_only_owned_and_imports_cannot_duplicate(organization):
    client, org, project, _, ids, headers = organization
    enable_timesheets(org)
    sprint = store.add_sprint(
        Sprint(
            project_id=project.id,
            name="Week",
            start_date=week(),
            end_date=week() + timedelta(days=4),
            committed_story_points=1,
        )
    )
    log = store.add_work_log(
        WorkLog(
            sprint_id=sprint.id,
            member_id=ids["member"],
            title="Timer",
            issue_id=uuid4(),
            hours_worked=2,
            logged_at=datetime.combine(week(), datetime.min.time(), UTC),
        )
    )
    base = f"/organizations/{org.id}"
    preview = client.get(base + f"/time-preview?week={week()}", headers=headers["member"])
    assert preview.status_code == 200 and len(preview.json()["entries"]) == 1
    assert store.workspace_records("time_sheets") == []
    entries = preview.json()["entries"]
    response = client.put(
        base + f"/timesheets/{week()}", headers=headers["member"], json=command(entries=entries)
    )
    assert response.status_code == 200, response.text
    assert (
        client.get(base + f"/time-preview?week={week()}", headers=headers["member"]).json()[
            "entries"
        ]
        == []
    )
    assert (
        client.put(
            base + f"/timesheets/{week()}",
            headers=headers["member"],
            json=command(1, entries=entries * 2),
        ).status_code
        == 409
    )
    assert (
        client.put(
            base + f"/timesheets/{week()}", headers=headers["lead"], json=command(entries=entries)
        ).status_code
        == 422
    )
    assert store.workspace_records("time_sheets")[0].entries[0].source_log_id == log.id


def test_overlapping_clock_entries_are_drafts_not_submittable(organization):
    client, org, _, _, ids, headers = organization
    enable_timesheets(org)
    entries = [
        {"day": str(week()), "minutes": 60, "start_minute": 540, "end_minute": 600},
        {"day": str(week()), "minutes": 60, "start_minute": 570, "end_minute": 630},
    ]
    saved = client.put(
        f"/organizations/{org.id}/timesheets/{week()}",
        headers=headers["member"],
        json=command(entries=entries),
    )
    assert saved.status_code == 200
    assert (
        submit(
            client,
            f"/organizations/{org.id}/timesheets",
            saved.json(),
            ids["admin"],
            headers["member"],
        ).status_code
        == 422
    )


def test_non_admin_delegate_can_review_only_currently_authorized_submissions(organization):
    client, org, project, _, ids, headers = organization
    org.member_ids.append(ids["outsider"])
    store.save_organization(org)
    manager(project, ids)
    base = f"/organizations/{org.id}"
    saved = sheet(client, org, headers["member"]).json()
    sent = submit(client, base + "/timesheets", saved, ids["lead"], headers["member"]).json()
    today = str(datetime.now(UTC).date())
    granted = client.post(
        base + "/delegations",
        headers=headers["lead"],
        json={
            "delegate_id": str(ids["outsider"]),
            "start_date": today,
            "end_date": today,
            "kinds": ["sheet"],
        },
    )
    assert granted.status_code == 201
    queue = client.get(base + "/company", headers=headers["outsider"]).json()["approvals"]
    assert len(queue) == 1 and queue[0]["delegated"]
    assert client.get(base + "/dashboard", headers=headers["outsider"]).status_code == 403
    assert (
        client.post(
            base + "/delegations",
            headers=headers["outsider"],
            json={
                "delegate_id": str(ids["admin"]),
                "start_date": today,
                "end_date": today,
                "kinds": ["sheet"],
            },
        ).status_code
        == 403
    )
    project.manager_ids = []
    project.reporting_lines = {}
    store.save_project(project)
    assert (
        client.post(
            base + f"/timesheets/{sent['id']}/decision",
            headers=headers["outsider"],
            json=command(sent["version"], action="approve"),
        ).status_code
        == 404
    )


def test_receipt_quota_and_required_scan_are_transactional(organization, monkeypatch):
    from app.config import settings

    client, org, _, _, _, headers = organization
    configure(client, org, headers["admin"], receipt_quota_mb=5)
    first, second = expense(client, org, headers["member"]), expense(client, org, headers["member"])
    base = f"/organizations/{org.id}/expenses"
    monkeypatch.setattr(settings, "receipt_scan_host", "")
    monkeypatch.setattr(settings, "receipt_scan_required", True)
    assert (
        client.post(
            base + f"/{first['id']}/receipt?expected_version=1",
            headers=headers["member"],
            content=b"%PDF-safe",
        ).status_code
        == 503
    )
    assert store.workspace_records("expense_receipts") == []
    monkeypatch.setattr(settings, "receipt_scan_required", False)
    assert (
        client.post(
            base + f"/{first['id']}/receipt?expected_version=1",
            headers=headers["member"],
            content=b"%PDF-" + b"x" * (5 * 1024 * 1024 - 5),
        ).status_code
        == 200
    )
    assert (
        client.post(
            base + f"/{second['id']}/receipt?expected_version=1",
            headers=headers["member"],
            content=b"%PDF-extra",
        ).status_code
        == 413
    )
    assert len(store.workspace_records("expense_receipts")) == 1


def test_offboarding_cancels_unused_project_invites_and_pauses_unlogged_timer(organization):
    from app.models import Invitation, Project, Timer

    client, org, project, _, ids, headers = organization
    other = store.add_project(
        Project(
            name="Other",
            key="OTH",
            owner_id=ids["lead"],
            organization_id=org.id,
            member_ids=[ids["lead"]],
        )
    )
    invitation = store.add_invitation(
        Invitation(project_id=other.id, invited_by=ids["lead"], email="member@example.com")
    )
    timer = store.save_timer(
        Timer(
            id=ids["member"],
            project_id=project.id,
            issue_id=uuid4(),
            started_at=datetime.now(UTC) - timedelta(minutes=5),
        )
    )
    result = client.post(
        f"/organizations/{org.id}/employees/{ids['member']}/offboard",
        headers=headers["admin"],
        json=command(
            confirm_name="Member",
            completed_tasks=["handover", "equipment", "external_access", "approvals"],
        ),
    )
    assert result.status_code == 200, result.text
    assert store.get_invitation(invitation.id).status == "cancelled"
    paused = store.get_timer(ids["member"])
    assert (
        paused.started_at is None and paused.banked >= 300 and paused.version == timer.version + 1
    )


def test_retention_review_explicitly_blocks_account_erasure_with_financial_records(organization):
    from app.auth import hash_password

    client, org, _, _, ids, headers = organization
    configure(client, org, headers["admin"], retain_financial_on_deletion=True)
    assert sheet(client, org, headers["member"]).status_code == 200
    user = store.get_user(ids["member"])
    user["password_hash"] = hash_password("correct horse battery")
    store.add_user(user)
    result = client.request(
        "DELETE", "/auth/me", headers=headers["member"], json={"password": "correct horse battery"}
    )
    assert result.status_code == 409 and "retention" in result.json()["detail"]
    assert store.get_user(ids["member"]) and len(store.workspace_records("time_sheets")) == 1


def test_overdue_approvals_and_missing_time_reminders_remain_permission_scoped(organization):
    from app.routers.workspace import actions

    client, org, _, _, ids, headers = organization
    configure(
        client,
        org,
        headers["admin"],
        timesheet_enabled=True,
        timesheet_reminders=True,
    )
    saved = sheet(client, org, headers["member"]).json()
    submit(client, f"/organizations/{org.id}/timesheets", saved, ids["admin"], headers["member"])
    row = store.workspace_records("time_sheets")[0]
    row.updated_at = datetime.now(UTC) - timedelta(days=5)
    store.save_workspace_record("time_sheets", row)
    queue = client.get(f"/organizations/{org.id}/company", headers=headers["admin"]).json()[
        "approvals"
    ]
    assert queue[0]["overdue"] and queue[0]["age_days"] == 5
    admin_actions = actions(ids["admin"], store.get_user(ids["admin"]))
    assert any(item["key"].startswith("approval-overdue:") for item in admin_actions)
    assert any(item["key"].startswith("timesheet-due:") for item in admin_actions)
    assert not any(
        item["key"].startswith("approval-overdue:")
        for item in actions(ids["lead"], store.get_user(ids["lead"]))
    )


def test_new_project_invitation_cannot_bypass_offboarding(organization):
    from app.auth import create_access_token
    from app.models import Invitation

    client, org, project, _, ids, headers = organization
    result = client.post(
        f"/organizations/{org.id}/employees/{ids['member']}/offboard",
        headers=headers["admin"],
        json=command(
            confirm_name="Member",
            completed_tasks=["handover", "equipment", "external_access", "approvals"],
        ),
    )
    assert result.status_code == 200
    invitation = store.add_invitation(
        Invitation(project_id=project.id, email="member@example.com", invited_by=ids["lead"])
    )
    fresh = {"Authorization": f"Bearer {create_access_token(ids['member'], '2')}"}
    rejected = client.post(f"/invitations/{invitation.id}/accept", headers=fresh)
    assert rejected.status_code == 410, rejected.text
    assert ids["member"] not in store.get_organization(org.id).member_ids
