"""Company timesheet/expense state machines, scopes and retry safety."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest

from app.company_models import Policy
from app.store import store
from tests.image_fixtures import raster
from tests.test_organization import organization as organization


def week():
    today = datetime.now(UTC).date() - timedelta(days=7)
    return today - timedelta(days=today.weekday())


def command(version=0, **changes):
    return {"operation_id": str(uuid4()), "expected_version": version, **changes}


def enable_timesheets(org):
    rows = store.workspace_records("company_policies", id=org.id)
    config = rows[0] if rows else Policy(id=org.id, organization_id=org.id)
    if not config.timesheet_enabled:
        config.timesheet_enabled = True
        config.version += 1
        store.save_workspace_record("company_policies", config)


def sheet(client, org, headers, version=0, **changes):
    enable_timesheets(org)
    payload = command(
        version, entries=[{"day": str(week()), "minutes": 480, "note": "Company work"}], **changes
    )
    return client.put(f"/organizations/{org.id}/timesheets/{week()}", headers=headers, json=payload)


def test_time_entry_stays_disabled_until_policy_is_configured(organization):
    client, org, _, _, _, headers = organization
    payload = command(entries=[{"day": str(week()), "minutes": 60, "note": "Company work"}])

    response = client.put(
        f"/organizations/{org.id}/timesheets/{week()}", headers=headers["member"], json=payload
    )

    assert response.status_code == 409
    assert "disabled" in response.json()["detail"]
    assert store.workspace_records("time_sheets") == []


def test_expense_receipt_ids_cannot_be_read_through_another_organization(organization):
    client, org, _, other, _, headers = organization
    claim = expense(client, org, headers["member"])
    receipt = b"%PDF-1.4\norganization scoped receipt"
    upload = client.post(
        f"/organizations/{org.id}/expenses/{claim['id']}/receipt?expected_version=1",
        headers=headers["member"],
        content=receipt,
    )
    assert upload.status_code == 200

    through_other_org = client.get(
        f"/organizations/{other.id}/expenses/{claim['id']}/receipt",
        headers=headers["outsider"],
    )
    outside_original_org = client.get(
        f"/organizations/{org.id}/expenses/{claim['id']}/receipt",
        headers=headers["outsider"],
    )

    assert through_other_org.status_code == 404
    assert outside_original_org.status_code == 404


def test_disabled_receipt_capability_rejects_uploads_and_downloads(organization, monkeypatch):
    client, org, _, _, _, headers = organization
    claim = expense(client, org, headers["member"])
    path = f"/organizations/{org.id}/expenses/{claim['id']}/receipt"
    monkeypatch.setattr("app.routers.business.settings.receipt_uploads_enabled", False)

    upload = client.post(
        path + "?expected_version=1",
        headers=headers["member"],
        content=b"%PDF-1.4 disabled capability",
    )
    download = client.get(path, headers=headers["member"])

    assert upload.status_code == 409
    assert download.status_code == 409
    assert store.workspace_records("expense_receipts") == []


def expense(client, org, headers):
    rows = store.workspace_records("company_policies", id=org.id)
    config = rows[0] if rows else Policy(id=org.id, organization_id=org.id)
    if not config.expense_enabled:
        config.expense_enabled = True
        config.version += 1
        store.save_workspace_record("company_policies", config)
    claim_id = str(uuid4())
    payload = command(
        id=claim_id,
        title="Train to client",
        expense_date=str(week()),
        amount="42.10",
        currency="INR",
        category="travel",
    )
    response = client.put(
        f"/organizations/{org.id}/expenses/{claim_id}", headers=headers, json=payload
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_expenses_stay_disabled_until_policy_is_configured(organization):
    client, org, _, _, _, headers = organization
    claim_id = str(uuid4())
    payload = command(
        id=claim_id,
        title="Train to client",
        expense_date=str(week()),
        amount="42.10",
        currency="INR",
        category="travel",
    )

    response = client.put(
        f"/organizations/{org.id}/expenses/{claim_id}", headers=headers["member"], json=payload
    )

    assert response.status_code == 409
    assert "disabled" in response.json()["detail"]
    assert store.workspace_records("expense_claims") == []


def submit(client, base, record, reviewer, headers):
    return client.post(
        f"{base}/{record['id']}/submit",
        headers=headers,
        json=command(record["version"], reviewer_id=str(reviewer)),
    )


def test_weekly_time_all_users_role_scope_and_locking(organization):
    client, org, project, other, ids, headers = organization
    response = sheet(client, org, headers["member"])
    assert response.status_code == 200, response.text
    record = response.json()
    base = f"/organizations/{org.id}"
    own = client.get(f"{base}/operations?week={week()}", headers=headers["member"])
    assert own.headers["cache-control"] == "no-store"
    assert len(own.json()["people"]) == 1
    admin = client.get(f"{base}/operations?week={week()}", headers=headers["admin"]).json()
    assert len(admin["people"]) == 3 and len(admin["sheets"]) == 1
    assert (
        client.get(f"{base}/operations?week={week()}", headers=headers["outsider"]).status_code
        == 404
    )
    assert (
        client.get(
            f"/organizations/{other.id}/operations?week={week()}", headers=headers["member"]
        ).status_code
        == 404
    )
    assert (
        client.get(f"{base}/operations?week={week()}", headers=headers["lead"]).json()["sheets"]
        == []
    )
    sent = submit(client, base + "/timesheets", record, ids["admin"], headers["member"])
    assert sent.status_code == 200, sent.text
    assert sheet(client, org, headers["member"], version=sent.json()["version"]).status_code == 409
    approved = client.post(
        base + f"/timesheets/{record['id']}/decision",
        headers=headers["admin"],
        json=command(sent.json()["version"], action="approve"),
    )
    assert approved.status_code == 200 and approved.json()["status"] == "approved"
    assert (
        sheet(client, org, headers["member"], version=approved.json()["version"]).status_code == 409
    )


def test_operations_supports_bounded_pages_and_filtered_totals(organization):
    client, org, _, _, _, headers = organization
    claims = [expense(client, org, headers["member"]) for _ in range(3)]

    page = client.get(
        f"/organizations/{org.id}/operations?week={week()}&offset=1&limit=1",
        headers=headers["admin"],
    )

    assert page.status_code == 200
    assert page.headers["x-expenses-total-count"] == "3"
    assert len(page.json()["expenses"]) == 1
    assert page.json()["expenses"][0]["id"] == claims[1]["id"]


@pytest.mark.parametrize(
    "changes",
    [
        {"entries": [{"day": "2030-01-01", "minutes": 60}]},
        {"entries": [{"day": str(week()), "minutes": 1440}, {"day": str(week()), "minutes": 1}]},
        {"entries": [{"day": str(week()), "minutes": -1}]},
        {"timezone": "Not/AZone"},
    ],
)
def test_time_validation(organization, changes):
    client, org, _, _, _, headers = organization
    enable_timesheets(org)
    payload = {**command(entries=[]), **changes}
    assert (
        client.put(
            f"/organizations/{org.id}/timesheets/{week()}", json=payload, headers=headers["member"]
        ).status_code
        == 422
    )
    assert store.workspace_records("time_sheets") == []


def test_week_time_idempotency_cas_and_transaction_rollback(organization, monkeypatch):
    client, org, _, _, _, headers = organization
    enable_timesheets(org)
    path = f"/organizations/{org.id}/timesheets/{week()}"
    payload = command(entries=[{"day": str(week()), "minutes": 120}])
    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(
            executor.map(
                lambda _: client.put(path, json=payload, headers=headers["member"]), range(2)
            )
        )
    assert [r.status_code for r in results] == [200, 200]
    assert results[0].json() == results[1].json()
    assert len(store.workspace_records("time_sheets")) == 1
    assert (
        client.put(path, json={**payload, "entries": []}, headers=headers["member"]).status_code
        == 409
    )
    different = {**payload, "operation_id": str(uuid4())}
    assert client.put(path, json=different, headers=headers["member"]).status_code == 409
    original = store.save_workspace_record

    def fail(collection, record):
        if collection == "business_operations":
            raise RuntimeError("Database failure")
        return original(collection, record)

    monkeypatch.setattr(store, "save_workspace_record", fail)
    failed = client.put(path, json=command(1, entries=[]), headers=headers["member"])
    assert failed.status_code == 500
    assert failed.json() == {"detail": "Internal server error", "outcome": "unknown"}
    assert failed.headers.get("x-request-id")
    assert store.workspace_records("time_sheets")[0].version == 1


@pytest.mark.parametrize("receipt", [False, True])
def test_reset_while_waiting_for_write_lock_rejects_financial_mutation(
    organization, monkeypatch, receipt
):
    client, org, _, _, ids, headers = organization
    claim = expense(client, org, headers["member"]) if receipt else None
    atomic = store.atomic

    def reset_then_apply(callback):
        user = store.get_user(ids["member"])
        user["token_version"] = "2"
        store.add_user(user)
        return atomic(callback)

    monkeypatch.setattr(store, "atomic", reset_then_apply)
    if receipt:
        response = client.post(
            f"/organizations/{org.id}/expenses/{claim['id']}/receipt?expected_version=1",
            headers=headers["member"],
            content=b"%PDF-test",
        )
        assert store.workspace_records("expense_receipts") == []
        assert store.workspace_records("expense_claims")[0].version == 1
    else:
        response = sheet(client, org, headers["member"])
        assert store.workspace_records("time_sheets") == []
    assert response.status_code == 401


def test_manager_queue_return_resubmit_and_permission_recheck(organization):
    client, org, project, _, ids, headers = organization
    project.manager_ids = [ids["lead"]]
    project.reporting_lines = {str(ids["member"]): ids["lead"]}
    store.save_project(project)
    record = sheet(client, org, headers["member"]).json()
    base = f"/organizations/{org.id}"
    assert (
        submit(client, base + "/timesheets", record, ids["member"], headers["member"]).status_code
        == 422
    )
    sent = submit(client, base + "/timesheets", record, ids["lead"], headers["member"]).json()
    inbox = client.get("/auth/me/actions", headers=headers["lead"]).json()
    assert any(item["view"] == "operations" for item in inbox["items"])
    queue = client.get(
        f"{base}/operations?week={week() - timedelta(days=7)}", headers=headers["lead"]
    ).json()
    assert queue["review_queue"][0]["id"] == record["id"]
    path = base + f"/timesheets/{record['id']}/decision"
    decision = command(sent["version"], action="return", comment="Please explain Friday")
    returned = client.post(path, headers=headers["lead"], json=decision)
    assert returned.status_code == 200, returned.text
    assert returned.json()["status"] == "returned"
    assert client.post(path, headers=headers["lead"], json=decision).json() == returned.json()
    project.manager_ids = []
    store.save_project(project)
    assert client.post(path, headers=headers["lead"], json=decision).status_code in (403, 404)
    assert (
        sheet(client, org, headers["member"], version=returned.json()["version"]).status_code == 200
    )


def test_expense_receipt_approval_reimbursement_and_exact_retries(organization):
    client, org, _, _, ids, headers = organization
    claim = expense(client, org, headers["member"])
    base = f"/organizations/{org.id}/expenses"
    path = base + f"/{claim['id']}"
    assert submit(client, base, claim, ids["admin"], headers["member"]).status_code == 422
    receipt = b"%PDF-1.4\nSynthetic test receipt"
    uploaded = client.post(
        path + "/receipt?expected_version=1", headers=headers["member"], content=receipt
    )
    assert uploaded.status_code == 200, uploaded.text
    claim = uploaded.json()
    receipt_id = claim["receipt_id"]
    assert (
        client.post(
            path + "/receipt?expected_version=1", headers=headers["member"], content=receipt
        ).json()
        == claim
    )
    assert len(store.workspace_records("expense_receipts", organization_id=org.id)) == 1
    rejected = client.post(
        path + "/receipt?expected_version=1",
        headers=headers["member"],
        content=b"%PDF-1.4 Different receipt",
    )
    assert rejected.status_code == 409
    assert store.workspace_records("expense_receipts", organization_id=org.id)[0].id == UUID(
        receipt_id
    )
    assert client.get(path + "/receipt").status_code == 401
    assert client.get(path + "/receipt", headers=headers["lead"]).status_code == 404
    download = client.get(path + "/receipt", headers=headers["member"])
    assert download.content == receipt and download.headers["cache-control"] == "no-store"
    assert "attachment" in download.headers["content-disposition"]
    sent = submit(client, base, claim, ids["admin"], headers["member"])
    assert sent.status_code == 200, sent.text
    claim = sent.json()
    assert (
        client.post(
            path + "/receipt?expected_version=2", headers=headers["member"], content=receipt
        ).status_code
        == 409
    )
    own = client.post(
        path + "/decision",
        headers=headers["member"],
        json=command(claim["version"], action="approve"),
    )
    assert own.status_code == 403
    approved = client.post(
        path + "/decision",
        headers=headers["admin"],
        json=command(claim["version"], action="approve"),
    ).json()
    assert approved["status"] == "approved"
    assert (
        client.post(
            path + "/decision",
            headers=headers["admin"],
            json=command(approved["version"], action="record_paid"),
        ).status_code
        == 422
    )
    paid_command = command(
        approved["version"], action="record_paid", payment_reference="External-transfer-123"
    )
    paid = client.post(path + "/decision", headers=headers["admin"], json=paid_command)
    assert paid.status_code == 200 and paid.json()["status"] == "paid"
    assert (
        client.post(path + "/decision", headers=headers["admin"], json=paid_command).json()
        == paid.json()
    )
    exported = client.get("/auth/me/export", headers=headers["member"]).json()["company_operations"]
    assert exported["expense_claims"][0]["amount"] == "42.10"
    assert len(exported["expense_receipts"]) == 1
    csv = client.get(f"/organizations/{org.id}/expenses-export", headers=headers["admin"])
    assert csv.status_code == 200 and "42.10" in csv.text and "External-transfer-123" in csv.text
    assert (
        client.get(
            f"/organizations/{org.id}/expenses-export", headers=headers["member"]
        ).status_code
        == 403
    )
    history = client.get(
        f"/organizations/{org.id}/operations?week={week()}", headers=headers["member"]
    ).json()["history"]
    assert [row["action"] for row in history] == ["submitted", "approve", "record_paid"]


@pytest.mark.parametrize("kind", ["PNG", "JPEG"])
def test_image_receipts_are_decodable_and_preserve_the_original_bytes(organization, kind):
    client, org, _, _, _, headers = organization
    claim = expense(client, org, headers["member"])
    path = f"/organizations/{org.id}/expenses/{claim['id']}/receipt"
    image = raster(kind)
    saved = client.post(path + "?expected_version=1", headers=headers["member"], content=image)
    assert saved.status_code == 200
    downloaded = client.get(path, headers=headers["member"])
    assert downloaded.content == image
    assert downloaded.headers["content-type"] == f"image/{kind.lower()}"


@pytest.mark.parametrize("amount", ["-1", "0", "1.001", "NaN", "Infinity"])
def test_money_is_positive_exact_decimal(organization, amount):
    client, org, _, _, _, headers = organization
    claim_id = str(uuid4())
    payload = command(id=claim_id, title="Equipment", expense_date=str(week()), amount=amount)
    assert (
        client.put(
            f"/organizations/{org.id}/expenses/{claim_id}", headers=headers["member"], json=payload
        ).status_code
        == 422
    )


def test_private_receipt_types_limits_and_csv_formula_safety(organization):
    client, org, _, _, _, headers = organization
    enable_timesheets(org)
    claim = expense(client, org, headers["member"])
    path = f"/organizations/{org.id}/expenses/{claim['id']}/receipt?expected_version=1"
    malformed = client.post(
        path, headers=headers["member"], content=b"\x89PNG\r\n\x1a\n" + b"\0" * 32
    )
    assert malformed.status_code == 422
    assert store.workspace_records("expense_receipts") == []
    assert (
        client.post(path, headers=headers["member"], content=b"<svg>script</svg>").status_code
        == 415
    )
    assert (
        client.post(
            path, headers=headers["member"], content=b"%PDF-" + b"x" * (5 * 1024 * 1024)
        ).status_code
        == 413
    )
    record = client.put(
        f"/organizations/{org.id}/timesheets/{week()}",
        headers=headers["member"],
        json=command(entries=[{"day": str(week()), "minutes": 30, "note": "=HYPERLINK(unsafe)"}]),
    )
    assert record.status_code == 200
    csv = client.get(
        f"/organizations/{org.id}/timesheets-export?week={week()}", headers=headers["admin"]
    )
    assert "'=HYPERLINK(unsafe)" in csv.text
    assert (
        client.get(
            f"/organizations/{org.id}/timesheets-export?week={week()}", headers=headers["member"]
        ).status_code
        == 403
    )


def test_expense_export_quotes_formula_like_claim_fields(organization):
    client, org, _, _, _, headers = organization
    claim = expense(client, org, headers["member"])
    record = store.workspace_records("expense_claims", id=UUID(claim["id"]))[0]
    record.title = "=HYPERLINK(unsafe)"
    record.payment_reference = "@SUM(1,1)"
    store.save_workspace_record("expense_claims", record)

    response = client.get(
        f"/organizations/{org.id}/expenses-export", headers=headers["admin"]
    )

    assert response.status_code == 200
    assert "'=HYPERLINK(unsafe)" in response.text
    assert "'@SUM(1,1)" in response.text


def test_draft_claims_cannot_be_read_or_overwritten_across_accounts_or_orgs(organization):
    client, org, _, other, ids, headers = organization
    claim = expense(client, org, headers["member"])
    result = client.get(
        f"/organizations/{org.id}/operations?week={week()}", headers=headers["lead"]
    ).json()
    assert result["expenses"] == []
    payload = command(id=claim["id"], title="Overwrite", expense_date=str(week()), amount="1.00")
    assert (
        client.put(
            f"/organizations/{org.id}/expenses/{claim['id']}", headers=headers["lead"], json=payload
        ).status_code
        == 404
    )
    assert (
        client.put(
            f"/organizations/{other.id}/expenses/{claim['id']}",
            headers=headers["outsider"],
            json=payload,
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/organizations/{org.id}/expenses/{claim['id']}/decision",
            headers=headers["member"],
            json=command(1, action="record_paid", payment_reference="fake"),
        ).status_code
        == 403
    )


def test_account_deletion_cleans_claims_receipts_and_request_snapshots(organization):
    from app.auth import hash_password

    client, org, _, _, ids, headers = organization
    user = store.get_user(ids["member"])
    user["password_hash"] = hash_password("PrivatePass123!")
    store.add_user(user)
    claim = expense(client, org, headers["member"])
    path = f"/organizations/{org.id}/expenses/{claim['id']}"
    uploaded = client.post(
        path + "/receipt?expected_version=1", headers=headers["member"], content=b"%PDF-test"
    ).json()
    sent = submit(
        client, f"/organizations/{org.id}/expenses", uploaded, ids["admin"], headers["member"]
    ).json()
    assert (
        client.post(
            path + "/decision",
            headers=headers["admin"],
            json=command(sent["version"], action="approve"),
        ).status_code
        == 200
    )
    assert (
        client.request(
            "DELETE", "/auth/me", headers=headers["member"], json={"password": "PrivatePass123!"}
        ).status_code
        == 204
    )
    for collection in (
        "expense_claims",
        "expense_receipts",
        "business_decisions",
        "business_operations",
    ):
        assert store.workspace_records(collection) == []
