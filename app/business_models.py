"""Company operations, separate from sprint work logs and private journals."""

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class Command(BaseModel):
    operation_id: UUID
    expected_version: int = Field(ge=0)
    model_config = ConfigDict(extra="forbid")


class TimeEntry(BaseModel):
    day: date
    minutes: int = Field(gt=0, le=1440, strict=True)
    project_id: UUID | None = None
    note: str = Field(default="", max_length=500)
    source_log_id: UUID | None = None
    start_minute: int | None = Field(default=None, ge=0, le=1439)
    end_minute: int | None = Field(default=None, ge=1, le=1440)
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def valid_interval(self):
        if (self.start_minute is None) != (self.end_minute is None):
            raise ValueError("Enter both start and end times")
        if self.start_minute is not None and self.end_minute - self.start_minute != self.minutes:
            raise ValueError("Start/end times must match recorded minutes and stay within one day")
        return self


class SheetSave(Command):
    entries: list[TimeEntry] = Field(max_length=70)
    timezone: str = "UTC"

    @field_validator("timezone")
    @classmethod
    def valid_zone(cls, value):
        try:
            ZoneInfo(value)
        except (ValueError, KeyError) as error:
            raise ValueError("Choose an IANA timezone") from error
        return value


class Sheet(BaseModel):
    id: UUID
    organization_id: UUID
    user_id: UUID
    week: date
    timezone: str = "UTC"
    version: int = 0
    status: Literal["draft", "submitted", "approved", "returned"] = "draft"
    entries: list[TimeEntry] = Field(default_factory=list)
    reviewer_id: UUID | None = None
    review_comment: str = ""
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class ExpenseSave(Command):
    id: UUID = Field(default_factory=uuid4)
    title: str = Field(min_length=1, max_length=140)
    expense_date: date
    amount: Decimal = Field(gt=0, le=10000000, max_digits=10, decimal_places=2, allow_inf_nan=False)
    currency: Literal["INR", "USD", "EUR", "GBP", "AUD", "CAD", "SGD"] = "INR"
    category: Literal["travel", "meals", "equipment", "software", "other"] = "other"
    note: str = Field(default="", max_length=1500)
    timezone: str = "UTC"
    cost_centre: str = Field(default="", max_length=80)
    receipt_exception: str = Field(default="", max_length=500)

    @field_validator("title")
    @classmethod
    def title_required(cls, value):
        if not value.strip():
            raise ValueError("Name the expense")
        return value.strip()

    @field_validator("timezone")
    @classmethod
    def valid_zone(cls, value):
        try:
            ZoneInfo(value)
        except (ValueError, KeyError) as error:
            raise ValueError("Choose an IANA timezone") from error
        return value


class Expense(BaseModel):
    id: UUID
    organization_id: UUID
    user_id: UUID
    title: str
    expense_date: date
    amount: Decimal
    currency: str
    category: str
    note: str = ""
    timezone: str = "UTC"
    cost_centre: str = ""
    receipt_exception: str = ""
    policy_snapshot: dict[str, Any] = Field(default_factory=dict)
    version: int = 0
    status: Literal["draft", "submitted", "approved", "returned", "paid"] = "draft"
    reviewer_id: UUID | None = None
    receipt_id: UUID | None = None
    review_comment: str = ""
    payment_reference: str = ""
    paid_at: datetime | None = None
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class Submit(Command):
    reviewer_id: UUID


class Decision(Command):
    action: Literal["approve", "return", "withdraw", "record_paid"]
    comment: str = Field(default="", max_length=1500)
    payment_reference: str = Field(default="", max_length=120)


class BusinessOperation(BaseModel):
    id: UUID
    organization_id: UUID
    actor_id: UUID
    user_id: UUID
    record_id: UUID
    fingerprint: str
    result: dict[str, Any]


class BusinessDecision(BaseModel):
    id: UUID
    organization_id: UUID
    actor_id: UUID | None
    user_id: UUID
    record_id: UUID
    action: str
    comment: str = ""
    at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class ExpenseReceipt(BaseModel):
    id: UUID = Field(default_factory=uuid4)
    organization_id: UUID
    user_id: UUID
    record_id: UUID
    content_type: str
    digest: str
    data: str
    size_bytes: int = Field(default=0, ge=0)
    scan_status: Literal["clean", "not_scanned"] = "not_scanned"
