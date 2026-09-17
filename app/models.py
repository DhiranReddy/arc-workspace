from datetime import UTC, date, datetime, timedelta
from enum import StrEnum
from typing import Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, EmailStr, Field, model_validator

# Scrum sprints run one to four weeks. The cap is generous, but bounded: every
# summary walks the sprint day by day for each member.
MAX_SPRINT_DAYS = 90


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
    # Omit to put the story in the project's backlog. Work is collected before
    # it is scheduled, so a story does not need a sprint to exist.
    sprint_id: UUID | None = None
    title: str = Field(min_length=1, max_length=200)
    # What the lead writes about the story. The planner estimates from this.
    description: str = Field(default="", max_length=4000)
    issue_type: IssueType = IssueType.STORY
    story_points: int = Field(default=0, ge=0)
    assignee_id: UUID | None = None
    status: WorkStatus = WorkStatus.TODO
    # Stories that have to finish before this one can start.
    blocked_by: list[UUID] = Field(default_factory=list)


class Issue(IssueCreate):
    id: UUID = Field(default_factory=uuid4)
    # Held directly rather than reached through the sprint, because a backlog
    # story has no sprint to reach through.
    project_id: UUID
    # Bumped on every save. A caller that sends the version it read gets a 409
    # if someone else has written since, instead of silently overwriting them.
    version: int = 1
    # Stamped when the issue first reaches done, so a burndown has a date to plot
    # against. Issue status alone carries no history.
    completed_on: date | None = None


class IssueUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    story_points: int | None = Field(default=None, ge=0)
    assignee_id: UUID | None = None
    status: WorkStatus | None = None
    blocked_by: list[UUID] | None = None
    # Settable so imported or backdated work lands on the right burndown day.
    completed_on: date | None = None
    # The version the caller last read. Omit to accept last-write-wins.
    expected_version: int | None = Field(default=None, ge=1)


class UserCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: EmailStr
    password: str = Field(min_length=8, max_length=200)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=200)


class PasswordResetRequest(BaseModel):
    email: EmailStr


class PasswordReset(BaseModel):
    token: str = Field(min_length=1, max_length=2000)
    password: str = Field(min_length=8, max_length=200)


class UserPublic(BaseModel):
    id: UUID
    name: str
    email: EmailStr


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    key: str = Field(min_length=2, max_length=10, pattern=r"^[A-Za-z0-9]+$")


class Project(ProjectCreate):
    id: UUID = Field(default_factory=uuid4)
    owner_id: UUID
    member_ids: list[UUID] = Field(default_factory=list)


class InvitationCreate(BaseModel):
    email: EmailStr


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
    email: EmailStr
    capacity_hours_per_day: float = Field(default=8, gt=0, le=24)
    # Free text: "React, design systems" or "Postgres, data pipelines". The
    # planner matches stories against it.
    skills: str = Field(default="", max_length=300)


class MemberUpdate(BaseModel):
    capacity_hours_per_day: float | None = Field(default=None, gt=0, le=24)
    skills: str | None = Field(default=None, max_length=300)


class Member(MemberCreate):
    id: UUID = Field(default_factory=uuid4)


class SprintCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    goal: str = Field(default="", max_length=200)
    start_date: date
    end_date: date
    committed_story_points: int = Field(gt=0)

    @model_validator(mode="after")
    def check_dates(self) -> "SprintCreate":
        if self.end_date < self.start_date:
            raise ValueError("end_date must be on or after start_date")
        if (self.end_date - self.start_date).days + 1 > MAX_SPRINT_DAYS:
            raise ValueError(f"a sprint may not run longer than {MAX_SPRINT_DAYS} days")
        return self


class SprintUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    goal: str | None = Field(default=None, max_length=200)
    start_date: date | None = None
    end_date: date | None = None
    committed_story_points: int | None = Field(default=None, gt=0)


class SprintClose(BaseModel):
    """Where unfinished work goes when the sprint ends.

    None returns it to the backlog, which is where work waits when no next
    sprint exists yet.
    """

    carry_over_to: UUID | None = None


class SprintCloseReport(BaseModel):
    sprint: "Sprint"
    delivered_story_points: int
    carried_story_points: int
    carried_titles: list[str]
    carried_to: str | None


class Sprint(SprintCreate):
    id: UUID = Field(default_factory=uuid4)
    # Set when the sprint is closed. A closed sprint is history: its stories
    # stop moving and it no longer counts as the active one.
    closed_at: datetime | None = None
    # Membership is the project's, read live. A sprint-local copy only ever went stale.
    # ponytail: no per-sprint roster, so a member who leaves disappears from past sprint
    # summaries. Add a frozen roster when sprints need to stay historically accurate.
    project_id: UUID


class HolidayCreate(BaseModel):
    member_id: UUID
    start_date: date
    end_date: date
    reason: str = Field(default="Holiday", max_length=120)

    @model_validator(mode="after")
    def check_dates(self) -> "HolidayCreate":
        if self.end_date < self.start_date:
            raise ValueError("end_date must be on or after start_date")
        return self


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


class SignalLevel(StrEnum):
    RISK = "risk"
    WATCH = "watch"
    GOOD = "good"


class Signal(BaseModel):
    level: SignalLevel
    code: str
    message: str
    member_id: UUID | None = None


class BurndownPoint(BaseModel):
    day: date
    ideal_remaining: float
    # None for working days that have not happened yet.
    actual_remaining: int | None = None


class SprintNarrative(BaseModel):
    headline: str
    narrative: str
    signals: list[Signal]
    # "claude-opus-5" when written by the model, "rules" when it was unavailable.
    generated_by: str


class PlannedAssignment(BaseModel):
    issue_id: UUID
    title: str
    story_points: int
    estimated_hours: float
    assignee_id: UUID
    assignee_name: str
    reason: str


class UnplannedIssue(BaseModel):
    """A story the team has no room for. Surfaced, never silently dropped."""

    issue_id: UUID
    title: str
    story_points: int
    reason: str


class WorkloadRow(BaseModel):
    member_id: UUID
    member_name: str
    holiday_days: int
    available_hours: float
    # Work this person already owned before planning ran. The planner counts it
    # but cannot move it unless asked to rebalance, so it is reported separately:
    # otherwise a pre-existing overload looks like the plan's doing.
    existing_hours: float
    assigned_hours: float
    assigned_points: int
    utilization_percent: float
    over_capacity: bool


class AssignmentPlan(BaseModel):
    sprint_id: UUID
    # The share of each person's hours the plan deliberately left free.
    headroom_percent: int
    # "claude-opus-5" when the model estimated and matched, "rules" when the
    # plan was balanced on capacity alone.
    generated_by: str
    hours_per_point: float
    assignments: list[PlannedAssignment]
    unplanned: list[UnplannedIssue]
    workload: list[WorkloadRow]


class PlanApply(BaseModel):
    """Only the fields a lead may change before accepting a plan.

    A null owner takes the story off whoever holds it: how accepting a rebalance
    clears work the plan found no room for. Points are left alone when omitted.
    """

    issue_id: UUID
    story_points: int | None = Field(default=None, ge=0)
    assignee_id: UUID | None


class BlockedItem(BaseModel):
    title: str
    waiting_on: list[str]


class PersonStandup(BaseModel):
    member_id: UUID
    member_name: str
    finished: list[str]
    in_flight: list[str]
    blocked: list[BlockedItem]
    hours_logged: float
    # True when someone has nothing running and nothing finished: not an
    # accusation, but the thing a lead would otherwise miss.
    quiet: bool


class SprintStandup(BaseModel):
    sprint_id: UUID
    since: date
    days_left: int
    points_left: int
    people: list[PersonStandup]
    # In flight with nobody's name on it, which no person's section would show.
    ownerless_in_flight: list[str]


class Confidence(StrEnum):
    NONE = "none"
    LOW = "low"
    FAIR = "fair"


class Forecast(BaseModel):
    """How long the outstanding work is likely to take, and how much to trust it."""

    backlog_points: int
    # Stories with no estimate. They are not in backlog_points, because a zero
    # is not a small story -- it is an unknown one, and averaging it in would
    # quietly shorten the forecast.
    unestimated: int
    velocity_samples: list[int]
    average_velocity: float
    slowest: int
    fastest: int
    # None when there is not enough history to say anything honest.
    sprints_if_slow: float | None
    sprints_if_typical: float | None
    sprints_if_fast: float | None
    finish_if_typical: date | None
    confidence: Confidence
    caveats: list[str]


class SprintSummary(BaseModel):
    sprint: Sprint
    total_available_hours: float
    total_hours_worked: float
    committed_story_points: int
    completed_story_points: int
    completion_percent: float
    members: list[MemberSprintSummary]
    scoped_story_points: int
    burndown: list[BurndownPoint]
    signals: list[Signal]
    ai_summary: str


class MemoryKind(StrEnum):
    # Long-term: stays true until someone says otherwise.
    FACT = "fact"
    DECISION = "decision"
    PREFERENCE = "preference"
    # Episodic: something that happened, worth remembering why.
    EVENT = "event"


class MemoryCreate(BaseModel):
    kind: MemoryKind = MemoryKind.FACT
    summary: str = Field(min_length=1, max_length=280)
    # Who it is about, if anyone. The planner reads these as notes on that person.
    member_id: UUID | None = None

    @model_validator(mode="after")
    def strip(self) -> "MemoryCreate":
        self.summary = self.summary.strip()
        if not self.summary:
            raise ValueError("summary must not be blank")
        return self


class Memory(MemoryCreate):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    # None when the product recorded it itself, from a sprint closing or a plan.
    author_id: UUID | None = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class MemoryTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=2000)


class MemoryQuestion(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    # The conversation so far, so a follow-up like "and who else?" means something.
    history: list[MemoryTurn] = Field(default_factory=list, max_length=6)


class MemoryAnswer(BaseModel):
    answer: str
    generated_by: str
    # What the answer was drawn from, numbered as the answer cites them.
    sources: list[Memory]


class MemoryNotes(BaseModel):
    text: str = Field(min_length=1, max_length=8000)


class WorkEntryCreate(BaseModel):
    """One thing someone got done. Five small things are five entries."""

    # The day the work happened, which is not always the day it was written
    # down: Friday's work is often recorded on Monday morning.
    day: date
    text: str = Field(min_length=1, max_length=280)

    @model_validator(mode="after")
    def check(self) -> "WorkEntryCreate":
        self.text = self.text.strip()
        if not self.text:
            raise ValueError("text must not be blank")
        # A day of slack for whoever is already in tomorrow in their timezone.
        if self.day > datetime.now(UTC).date() + timedelta(days=1):
            raise ValueError("day cannot be in the future")
        return self


class WorkEntry(WorkEntryCreate):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    # Always the person who wrote it. Nobody records work on someone else's behalf.
    member_id: UUID
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class WorkReview(BaseModel):
    """A period of one person's work, for them and their lead to talk through."""

    member_id: UUID
    member_name: str
    period: str
    start: date
    end: date
    # Counted, never judged.
    entries_logged: int
    days_logged: int
    # Weekdays in the period so far, less leave: what days_logged is out of.
    working_days: int
    leave_days: int
    stories_completed: int
    points_completed: int
    hours_logged: float
    completed_titles: list[str]
    # Written. Empty without a model, when the record below is the review.
    summary: str
    developer: str = ""
    team_player: str = ""
    highlights: list[str] = Field(default_factory=list)
    generated_by: str
    entries: list[WorkEntry]
