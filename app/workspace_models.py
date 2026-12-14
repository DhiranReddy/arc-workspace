"""Private workspace records. Never return credential records in a public DTO."""

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from .business_models import BusinessDecision, BusinessOperation, Expense, ExpenseReceipt, Sheet
from .company_models import CompanyInvitation, CompanyOperation, Delegation, Employee, Policy
from .organization_models import OrganizationOperation, OrganizationTimeOff


class AppearanceChange(BaseModel):
    theme: Literal["light", "dark"]
    model_config = ConfigDict(extra="forbid")


class AppearancePreferences(AppearanceChange):
    id: UUID
    user_id: UUID


class WorkPreferences(BaseModel):
    id: UUID
    user_id: UUID
    timezone: str = "UTC"
    workday_start: int = Field(default=9, ge=0, le=23)
    quiet_start: int = Field(default=18, ge=0, le=23)
    quiet_end: int = Field(default=9, ge=0, le=23)
    reminders: bool = False
    model_config = ConfigDict(extra="forbid")

    @field_validator("timezone")
    @classmethod
    def valid_zone(cls, value):
        try:
            ZoneInfo(value)
        except (KeyError, ValueError) as error:
            raise ValueError("Choose an IANA timezone") from error
        return value


class BusyInterval(BaseModel):
    id: UUID = Field(default_factory=uuid4)
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def valid_range(self):
        hours = (self.ends_at - self.starts_at).total_seconds() / 3600
        if not 0 < hours <= 744:
            raise ValueError("Invalid busy interval")
        return self


class FocusCreate(BusyInterval):
    @model_validator(mode="after")
    def focus_range(self):
        if (self.ends_at - self.starts_at).total_seconds() > 12 * 3600:
            raise ValueError("Protect at most twelve hours at once")
        return self


class FocusBlock(FocusCreate):
    user_id: UUID


class ImpactDraft(BaseModel):
    id: UUID
    user_id: UUID
    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    text: str = Field(default="", max_length=12000)
    version: int = Field(default=0, ge=0)
    model_config = ConfigDict(extra="forbid")


class InboxReceipt(BaseModel):
    id: UUID
    user_id: UUID
    key: str = Field(max_length=180)
    at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class AuditEvent(BaseModel):
    id: UUID = Field(default_factory=uuid4)
    organization_id: UUID
    actor_id: UUID | None
    action: str
    target_id: UUID
    at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class CalendarConnection(BaseModel):
    id: UUID
    user_id: UUID
    provider: Literal["google", "microsoft"]
    encrypted_refresh: str
    busy: list[BusyInterval] = Field(default_factory=list)
    synced_at: datetime | None = None
    window_end: datetime | None = None


class ActionDelivery(BaseModel):
    id: UUID
    user_id: UUID
    day: str
    attempts: int = 0
    sent_at: datetime | None = None
    next_attempt: datetime = Field(default_factory=lambda: datetime.now(UTC))
    lease_until: datetime | None = None


class AiUsage(BaseModel):
    """Durable, content-free AI allowance and operational metrics for one scope/day."""

    id: UUID
    scope_id: UUID
    scope_type: Literal["organization", "project"]
    day: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    requests: int = Field(default=0, ge=0)
    reserved_tokens: int = Field(default=0, ge=0)
    input_chars: int = Field(default=0, ge=0)
    successes: int = Field(default=0, ge=0)
    fallbacks: int = Field(default=0, ge=0)
    total_latency_ms: int = Field(default=0, ge=0)
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class OutboxDelivery(BaseModel):
    """A committed external side effect, leased so several workers may drain it."""

    id: UUID
    user_id: UUID
    project_id: UUID
    kind: Literal["assignment"]
    actor_id: UUID
    sprint: str = Field(max_length=200)
    issue_ids: list[UUID] = Field(max_length=100)
    attempts: int = 0
    sent_at: datetime | None = None
    next_attempt: datetime = Field(default_factory=lambda: datetime.now(UTC))
    lease_until: datetime | None = None
    failed_at: datetime | None = None


class ReviewDraftRecord(BaseModel):
    """Validated browser review state, private to one account and project."""

    id: UUID
    user_id: UUID
    project_id: UUID
    kind: Literal["split", "triage"]
    entity_id: UUID
    revision: str = Field(min_length=1, max_length=200)
    record: dict
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class CommentDraftRecord(BaseModel):
    """Private comment composer state for recovery on another signed-in device."""

    id: UUID
    user_id: UUID
    project_id: UUID
    issue_id: UUID
    revision: str = Field(min_length=1, max_length=200)
    draft: dict
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class JournalDraftRecord(BaseModel):
    """Private journal composer state, scoped to one account and project."""

    id: UUID
    user_id: UUID
    project_id: UUID
    revision: str = Field(min_length=1, max_length=200)
    draft: dict
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class GuestAccount(BaseModel):
    """A sign-up-free demo account, erased once expires_at passes."""

    id: UUID
    user_id: UUID
    expires_at: datetime


WORKSPACE_COLLECTIONS = {
    "guest_accounts": GuestAccount,
    "journal_drafts": JournalDraftRecord,
    "comment_drafts": CommentDraftRecord,
    "review_drafts": ReviewDraftRecord,
    "outbox_deliveries": OutboxDelivery,
    "company_policies": Policy,
    "company_delegations": Delegation,
    "company_employees": Employee,
    "company_invitations": CompanyInvitation,
    "company_operations": CompanyOperation,
    "time_sheets": Sheet,
    "expense_claims": Expense,
    "expense_receipts": ExpenseReceipt,
    "business_operations": BusinessOperation,
    "business_decisions": BusinessDecision,
    "organization_time_off": OrganizationTimeOff,
    "organization_operations": OrganizationOperation,
    "ui_preferences": AppearancePreferences,
    "work_preferences": WorkPreferences,
    "focus_blocks": FocusBlock,
    "impact_drafts": ImpactDraft,
    "inbox_receipts": InboxReceipt,
    "audit_events": AuditEvent,
    "calendar_connections": CalendarConnection,
    "action_deliveries": ActionDelivery,
    "ai_usage": AiUsage,
}
