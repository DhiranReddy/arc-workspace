"""Explicit company policy and lifecycle records; no assumed regional HR rules."""

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .business_models import Command

Currency = Literal["INR", "USD", "EUR", "GBP", "AUD", "CAD", "SGD"]
Category = Literal["travel", "meals", "equipment", "software", "other"]
Days = Decimal


class ExpenseLimit(BaseModel):
    currency: Currency
    category: Category
    amount: Decimal = Field(gt=0, le=10000000, decimal_places=2, allow_inf_nan=False)
    model_config = ConfigDict(extra="forbid")


class CompanyPolicy(BaseModel):
    timesheet_enabled: bool = False
    expense_enabled: bool = False
    currencies: list[Currency] = Field(
        default_factory=lambda: ["INR", "USD", "EUR", "GBP", "AUD", "CAD", "SGD"],
        min_length=1,
        max_length=7,
    )
    expense_limits: list[ExpenseLimit] = Field(default_factory=list, max_length=35)
    cost_centres: list[str] = Field(default_factory=list, max_length=50)
    cost_centre_required: bool = False
    receipt_required: bool = True
    allow_receipt_exception: bool = False
    receipt_quota_mb: int = Field(default=100, ge=5, le=100000)
    leave_requests_enabled: bool = False
    leave_enabled: bool = False
    annual_leave_days: Decimal = Field(
        default=Decimal("0"), ge=0, le=366, decimal_places=1, allow_inf_nan=False
    )
    leave_accrual: Literal["annual", "monthly_completed"] = "annual"
    approval_overdue_days: int = Field(default=3, ge=1, le=30)
    timesheet_reminders: bool = False
    retain_financial_on_deletion: bool = False
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def coherent(self):
        self.cost_centres = [item.strip() for item in self.cost_centres]
        if any(not item or len(item) > 80 for item in self.cost_centres):
            raise ValueError("Name each cost centre using up to 80 characters")
        if len(set(self.cost_centres)) != len(self.cost_centres) or len(
            set(self.currencies)
        ) != len(self.currencies):
            raise ValueError("List each currency and cost centre once")
        if self.cost_centre_required and not self.cost_centres:
            raise ValueError("Add cost centres before requiring them")
        keys = [(item.currency, item.category) for item in self.expense_limits]
        if len(set(keys)) != len(keys):
            raise ValueError("Set each category/currency limit once")
        return self


class PolicyChange(CompanyPolicy, Command):
    pass


class Policy(CompanyPolicy):
    id: UUID
    organization_id: UUID
    version: int = 0
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class DelegationCreate(BaseModel):
    id: UUID = Field(default_factory=uuid4)
    delegate_id: UUID
    start_date: date
    end_date: date
    kinds: list[Literal["sheet", "expense", "leave"]] = Field(min_length=1, max_length=3)
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def bounded(self):
        if not 0 <= (self.end_date - self.start_date).days <= 90:
            raise ValueError("Delegate for up to 91 calendar days")
        if len(set(self.kinds)) != len(self.kinds):
            raise ValueError("Choose each approval type once")
        return self


class Delegation(DelegationCreate):
    organization_id: UUID
    user_id: UUID
    cancelled_at: datetime | None = None


class EmployeeChange(Command):
    department: str = Field(default="", max_length=80)
    location: str = Field(default="", max_length=80)
    start_date: date | None = None
    leave_allowance: Decimal | None = Field(
        default=None, ge=0, le=366, decimal_places=1, allow_inf_nan=False
    )


class Employee(BaseModel):
    id: UUID
    organization_id: UUID
    user_id: UUID
    department: str = ""
    location: str = ""
    start_date: date | None = None
    leave_allowance: Decimal | None = None
    completed_tasks: list[str] = Field(default_factory=list)
    status: Literal["active", "offboarded"] = "active"
    version: int = 0
    offboarded_at: datetime | None = None
    offboarding_tasks: list[str] = Field(default_factory=list)


class ChecklistChange(Command):
    completed_tasks: list[Literal["profile", "manager", "policies", "security"]] = Field(
        max_length=4
    )


class FinanceChange(BaseModel):
    finance: bool
    model_config = ConfigDict(extra="forbid")


class CompanyInvitationCreate(BaseModel):
    id: UUID = Field(default_factory=uuid4)
    email: str = Field(min_length=3, max_length=254)
    model_config = ConfigDict(extra="forbid")

    @field_validator("email")
    @classmethod
    def email_address(cls, value):
        from email_validator import validate_email

        return validate_email(value.strip(), check_deliverability=False).normalized.lower()


class CompanyInvitation(CompanyInvitationCreate):
    organization_id: UUID
    invited_by: UUID | None
    expires_at: datetime
    status: Literal["pending", "accepted", "cancelled", "expired"] = "pending"


class Offboard(Command):
    replacement_id: UUID | None = None
    confirm_name: str = Field(min_length=1, max_length=200)
    completed_tasks: list[Literal["handover", "equipment", "external_access", "approvals"]] = Field(
        min_length=4, max_length=4
    )


class CompanyOperation(BaseModel):
    id: UUID
    organization_id: UUID
    actor_id: UUID | None
    user_id: UUID | None = None
    action: str
    fingerprint: str
    result: dict
