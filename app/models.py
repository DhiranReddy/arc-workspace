from datetime import UTC, date, datetime, timedelta
from enum import StrEnum
from uuid import UUID, uuid4

from pydantic import BaseModel, Field


class WorkStatus(StrEnum):
    TODO = "todo"
    IN_PROGRESS = "in_progress"
    DONE = "done"


class IssueType(StrEnum):
    STORY = "story"
    FEATURE = "feature"
    TASK = "task"
    BUG = "bug"


class IssueCreate(BaseModel):
    sprint_id: UUID
    title: str = Field(min_length=1, max_length=200)
    issue_type: IssueType = IssueType.STORY
    story_points: int = Field(default=0, ge=0)
    assignee_id: UUID | None = None
    status: WorkStatus = WorkStatus.TODO


class Issue(IssueCreate):
    id: UUID = Field(default_factory=uuid4)


class IssueUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    story_points: int | None = Field(default=None, ge=0)
    assignee_id: UUID | None = None
    status: WorkStatus | None = None


class UserCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: str = Field(min_length=3, max_length=200)
    password: str = Field(min_length=8, max_length=200)


class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=200)
    password: str = Field(min_length=8, max_length=200)


class UserPublic(BaseModel):
    id: UUID
    name: str
    email: str


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    key: str = Field(min_length=2, max_length=10, pattern=r"^[A-Za-z0-9]+$")


class Project(ProjectCreate):
    id: UUID = Field(default_factory=uuid4)
    owner_id: UUID
    member_ids: list[UUID] = Field(default_factory=list)


class InvitationCreate(BaseModel):
    email: str = Field(min_length=3, max_length=200)


class Invitation(InvitationCreate):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    invited_by: UUID
    status: str = "pending"
    acceptance_path: str = ""
    expires_at: datetime = Field(default_factory=lambda: datetime.now(UTC) + timedelta(days=7))


class AuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserPublic


class MemberCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: str = Field(min_length=3, max_length=200)
    capacity_hours_per_day: float = Field(default=8, gt=0, le=24)


class Member(MemberCreate):
    id: UUID = Field(default_factory=uuid4)


class SprintCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    start_date: date
    end_date: date
    committed_story_points: int = Field(gt=0)


class Sprint(SprintCreate):
    id: UUID = Field(default_factory=uuid4)
    # Membership is the project's, read live. A sprint-local copy only ever went stale.
    # ponytail: no per-sprint roster, so a member who leaves disappears from past sprint
    # summaries. Add a frozen roster when sprints need to stay historically accurate.
    project_id: UUID


class HolidayCreate(BaseModel):
    member_id: UUID
    start_date: date
    end_date: date
    reason: str = Field(default="Holiday", max_length=120)


class Holiday(HolidayCreate):
    id: UUID = Field(default_factory=uuid4)


class WorkLogCreate(BaseModel):
    sprint_id: UUID
    member_id: UUID
    title: str = Field(min_length=1, max_length=200)
    story_points: int = Field(default=0, ge=0)
    hours_worked: float = Field(default=0, ge=0)
    status: WorkStatus = WorkStatus.DONE
    logged_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class WorkLog(WorkLogCreate):
    id: UUID = Field(default_factory=uuid4)


class MemberSprintSummary(BaseModel):
    member_id: UUID
    member_name: str
    working_days: int
    holiday_days: int
    available_hours: float
    hours_worked: float
    story_points_completed: int
    utilization_percent: float


class SprintSummary(BaseModel):
    sprint: Sprint
    total_available_hours: float
    total_hours_worked: float
    committed_story_points: int
    completed_story_points: int
    completion_percent: float
    members: list[MemberSprintSummary]
    ai_summary: str
