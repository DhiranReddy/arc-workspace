"""Organization calendar records and durable rescheduling receipts."""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from .models import OrganizationEvent


class TimeOffCreate(BaseModel):
    id: UUID = Field(default_factory=uuid4)
    label: str = Field(min_length=1, max_length=120)
    start_date: date
    end_date: date
    timezone: str = "UTC"
    member_ids: list[UUID] | None = Field(default=None, max_length=500)
    half_day: bool = False
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def valid_dates(self):
        self.label = self.label.strip()
        if not self.label:
            raise ValueError("Name the time off")
        if not 0 <= (self.end_date - self.start_date).days <= 365:
            raise ValueError("Choose a date range of up to one year")
        if self.half_day and self.start_date != self.end_date:
            raise ValueError("A half day must have a single date")
        if self.member_ids is not None and (
            not self.member_ids or len(set(self.member_ids)) != len(self.member_ids)
        ):
            raise ValueError("Choose at least one person, once each")
        try:
            ZoneInfo(self.timezone)
        except (ValueError, KeyError) as error:
            raise ValueError("Choose an IANA timezone") from error
        return self


class OrganizationTimeOff(TimeOffCreate):
    organization_id: UUID
    created_by: UUID | None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    cancelled_at: datetime | None = None
    cancelled_by: UUID | None = None


class EventReschedule(BaseModel):
    operation_id: UUID
    expected_revision: int = Field(ge=0)
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    timezone: str = "UTC"
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def valid_time(self):
        self.starts_at, self.ends_at = self.starts_at.astimezone(UTC), self.ends_at.astimezone(UTC)
        if not timedelta(0) < self.ends_at - self.starts_at <= timedelta(days=7):
            raise ValueError("Event end must follow its start, within seven days")
        try:
            ZoneInfo(self.timezone)
        except (ValueError, KeyError) as error:
            raise ValueError("Choose an IANA timezone") from error
        return self


class OrganizationOperation(BaseModel):
    id: UUID
    organization_id: UUID
    actor_id: UUID
    event_id: UUID
    fingerprint: str
    result: OrganizationEvent
