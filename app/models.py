from datetime import UTC, date, datetime, timedelta
from enum import StrEnum
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    model_validator,
)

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


class Priority(StrEnum):
    """How much it matters that a story is done soon, as the team judges it.
    The backlog's rank says what comes next; this says how much is riding on it."""

    HIGH = "high"
    MEDIUM = "medium"
    LOW = "low"


class DeliveryRiskReason(StrEnum):
    UNDERESTIMATED = "underestimated"
    BLOCKED = "blocked"
    SCOPE_CHANGED = "scope_changed"
    OWNER_UNAVAILABLE = "owner_unavailable"
    EXTERNAL_DEPENDENCY = "external_dependency"
    REVIEW_TESTING_DELAY = "review_testing_delay"


def _labels(value: list[str]) -> list[str]:
    """Trimmed, lower-cased and each once, so "iOS" and "ios " filter as one."""
    return list(dict.fromkeys(label.strip().lower() for label in value if label.strip()))


Labels = Annotated[
    list[Annotated[str, Field(max_length=30)]], Field(max_length=10), AfterValidator(_labels)
]


class ChecklistItem(BaseModel):
    """One thing a story needs done -- an acceptance criterion, usually."""

    id: UUID = Field(default_factory=uuid4)
    text: str = Field(min_length=1, max_length=200)
    done: bool = False

    @model_validator(mode="after")
    def strip(self) -> "ChecklistItem":
        self.text = self.text.strip()
        if not self.text:
            raise ValueError("text must not be blank")
        return self


Checklist = Annotated[list[ChecklistItem], Field(max_length=30)]


class PullRequestLink(BaseModel):
    """A pull request that names a story, as GitHub last said it stood."""

    url: str
    number: int
    title: str = ""
    state: Literal["open", "merged", "closed"]
    author: str = ""


class IssueCreate(BaseModel):
    # Omit to put the story in the project's backlog. Work is collected before
    # it is scheduled, so a story does not need a sprint to exist.
    sprint_id: UUID | None = None
    title: str = Field(min_length=1, max_length=200)
    # What the lead writes about the story. The planner estimates from this.
    description: str = Field(default="", max_length=4000)
    issue_type: IssueType = IssueType.STORY
    priority: Priority = Priority.MEDIUM
    story_points: int = Field(default=0, ge=0)
    assignee_id: UUID | None = None
    status: WorkStatus = WorkStatus.TODO
    # Stories that have to finish before this one can start.
    blocked_by: list[UUID] = Field(default_factory=list)
    # The larger piece of work it is part of, if any.
    epic_id: UUID | None = None
    labels: Labels = Field(default_factory=list)
    checklist: Checklist = Field(default_factory=list)
    # A structured explanation for work at risk or carried over. It describes
    # delivery conditions, never a person's performance.
    delivery_risk_reason: DeliveryRiskReason | None = None


class Issue(IssueCreate):
    id: UUID = Field(default_factory=uuid4)
    # Its number in this project, shown as ATL-12 and what a pull request names.
    # 0 for stories created before numbering existed.
    number: int = 0
    # Held directly rather than reached through the sprint, because a backlog
    # story has no sprint to reach through.
    project_id: UUID
    # Bumped on every save. A caller that sends the version it read gets a 409
    # if someone else has written since, instead of silently overwriting them.
    version: int = 1
    # Stamped when the issue first reaches done, so a burndown has a date to plot
    # against. Issue status alone carries no history.
    completed_on: date | None = None
    # Stamped when work on it starts, which is what says a story has run long.
    started_on: date | None = None
    # Its place in the backlog, set by dragging it there. Unranked stories keep
    # the order they arrived in, so a rank sits between two story numbers.
    rank: float | None = None
    # Which of the board's columns it sits in, within its state. None: the
    # first column of that state.
    column: str | None = None
    # Pull requests naming it, newest first. Written only by GitHub's events.
    pull_requests: list[PullRequestLink] = Field(default_factory=list)
    # A replaced story stays addressable as history, but is not active work.
    split_into: list[UUID] = Field(default_factory=list)
    split_from: UUID | None = None

    @property
    def order(self) -> float:
        return self.rank if self.rank is not None else float(self.number)


class IssueUpdate(BaseModel):
    # An update carrying a field this does not know is refused rather than
    # answered 200 with nothing changed -- which is how moving a story into a
    # sprint went unnoticed: the field was dropped and the reply said success.
    model_config = ConfigDict(extra="forbid")

    # Into a sprint of this project, or null to return it to the backlog.
    sprint_id: UUID | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    priority: Priority | None = None
    story_points: int | None = Field(default=None, ge=0)
    assignee_id: UUID | None = None
    status: WorkStatus | None = None
    blocked_by: list[UUID] | None = None
    epic_id: UUID | None = None
    labels: Labels | None = None
    # The whole list, as it should now stand.
    checklist: Checklist | None = None
    delivery_risk_reason: DeliveryRiskReason | None = None
    rank: float | None = None
    # A board column by id. Sets the status to that column's state.
    column: str | None = None
    # Settable so imported or backdated work lands on the right burndown day.
    completed_on: date | None = None
    # The version the caller last read. Omit to start from the server's current
    # version; simultaneous writes can still conflict instead of losing data.
    expected_version: int | None = Field(default=None, ge=1)


class Attachment(BaseModel):
    """An image pasted into a story or a comment."""

    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    uploaded_by: UUID
    content_type: str
    # Base64: every record is written as JSON, which carries no raw bytes.
    data: str
    # Kept separately so quota checks never need to decode every stored image.
    # Zero identifies records written before this field existed.
    size_bytes: int = Field(default=0, ge=0)
    # Content digest enables a small indexed retry lookup without transferring
    # every stored image into the application process.
    digest: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class AttachmentSaved(BaseModel):
    id: UUID
    url: str


class EpicCreate(BaseModel):
    """A larger piece of work that several stories deliver between them."""

    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=1000)


class Epic(EpicCreate):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class EpicUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=1000)


class EpicSprint(BaseModel):
    """An epic's share of one sprint, for its timeline."""

    sprint_id: UUID
    name: str
    start_date: date
    end_date: date
    points: int
    done_points: int


class EpicProgress(Epic):
    stories: int
    done_stories: int
    points: int
    done_points: int
    sprints: list[EpicSprint] = Field(default_factory=list)
    # When its last open story is likely done, taking the open work in the order
    # the team will reach it -- the running sprints, then the backlog as ranked
    # -- at the team's usual pace. None when that cannot honestly be said.
    finish_if_typical: date | None = None
    forecast_note: str = ""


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


class EmailVerification(BaseModel):
    token: str = Field(min_length=1, max_length=2000)


class UserPublic(BaseModel):
    id: UUID
    name: str
    email: EmailStr
    email_notifications: bool = True
    digest: Literal["off", "daily", "weekly"] = "off"
    two_factor: bool = False
    # False until the address is confirmed. Accounts from before confirmation
    # existed read as confirmed.
    email_verified: bool = True
    # Unconfirmed, and on a server that can actually send the link. Without
    # email provider there is no link anyone could open, so nothing is asked of
    # them.
    confirmation_pending: bool = False
    # A sign-up-free demo account, erased after a day.
    guest: bool = False


class UserUpdate(BaseModel):
    # Assignment emails and journal reminders. Invitations and password resets
    # are always sent: they are asked for.
    email_notifications: bool | None = None
    # A summary by email of what changed: every weekday morning, every Monday, or never.
    digest: Literal["off", "daily", "weekly"] | None = None
    # An update carrying a field this does not know is refused rather than
    # answered 200 with nothing changed -- which is how moving a story into a
    # sprint went unnoticed: the field was dropped and the reply said success.
    model_config = ConfigDict(extra="forbid")


def _check_timezone(name: str | None) -> None:
    if name is None:
        return
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("timezone must be an IANA name, such as Asia/Kolkata") from None


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    key: str = Field(min_length=2, max_length=10, pattern=r"^[A-Za-z0-9]+$")
    # Where the team works. "Today" -- for the standup, the burndown, reviews and
    # the day a story was finished -- is the date there, not in UTC.
    timezone: str = Field(default="UTC", max_length=64)
    organization_id: UUID | None = None

    @model_validator(mode="after")
    def check_timezone(self) -> "ProjectCreate":
        _check_timezone(self.timezone)
        return self


TIME_OF_DAY = r"^([01]\d|2[0-3]):[0-5]\d$"


class BoardColumn(BaseModel):
    """A column on the board. Every column is one of the three states the rest
    of the product reasons about -- the standup, the burndown, the planner -- so
    a team can add "In review" without any of those learning what it means."""

    id: str = Field(min_length=1, max_length=40, pattern=r"^[a-z0-9_-]+$")
    name: str = Field(min_length=1, max_length=30)
    status: WorkStatus
    # How many active stories it may hold at most. None means unlimited.
    limit: int | None = Field(default=None, ge=1, le=99)


def _columns(columns: list[BoardColumn]) -> list[BoardColumn]:
    if len({column.id for column in columns}) != len(columns):
        raise ValueError("Two columns share an id")
    missing = set(WorkStatus) - {column.status for column in columns}
    if missing:
        raise ValueError(
            "The board needs a column for each of to do, in progress and done; missing "
            + ", ".join(sorted(missing))
        )
    return columns


Columns = Annotated[list[BoardColumn], Field(min_length=3, max_length=10), AfterValidator(_columns)]

DEFAULT_COLUMNS = [
    BoardColumn(id="todo", name="To do", status=WorkStatus.TODO, limit=5),
    BoardColumn(id="in_progress", name="In progress", status=WorkStatus.IN_PROGRESS, limit=4),
    BoardColumn(id="review", name="In review", status=WorkStatus.IN_PROGRESS, limit=3),
    BoardColumn(id="blocked", name="Blocked", status=WorkStatus.IN_PROGRESS),
    BoardColumn(id="done", name="Done", status=WorkStatus.DONE),
]

# The board every project had before review and blocked were columns of their
# own. A project still on it never chose its columns, so it gets today's default.
_FIRST_COLUMNS = [
    ("todo", "To do", None),
    ("in_progress", "In progress", None),
    ("done", "Done", None),
]


class ProjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    timezone: str | None = Field(default=None, max_length=64)
    # Times of day in the project's timezone, on weekdays. Null turns them off.
    # An update carrying a field this does not know is refused rather than
    # answered 200 with nothing changed -- which is how moving a story into a
    # sprint went unnoticed: the field was dropped and the reply said success.
    model_config = ConfigDict(extra="forbid")

    standup_post_time: str | None = Field(default=None, pattern=TIME_OF_DAY)
    journal_reminder_time: str | None = Field(default=None, pattern=TIME_OF_DAY)
    columns: Columns | None = None
    use_model: bool | None = None

    @model_validator(mode="after")
    def check_timezone(self) -> "ProjectUpdate":
        _check_timezone(self.timezone)
        return self


class Project(ProjectCreate):
    id: UUID = Field(default_factory=uuid4)
    owner_id: UUID
    member_ids: list[UUID] = Field(default_factory=list)
    # People who manage the team alongside the owner: settings, invitations and
    # everyone's reviews. The owner is always a lead without being listed here.
    lead_ids: list[UUID] = Field(default_factory=list)
    # v1 preserves legacy projects until their owner deliberately enables the
    # scoped policy. New projects use v2: delivery lead is not people manager.
    access_policy: Literal[1, 2] = 1
    manager_ids: list[UUID] = Field(default_factory=list)
    reporting_lines: dict[str, UUID] = Field(default_factory=dict)
    # When the standup is posted to Slack, and when people without a journal
    # entry that day are reminded. Local times in `timezone`; None is off.
    standup_post_time: str | None = None
    journal_reminder_time: str | None = None
    columns: list[BoardColumn] = Field(default_factory=lambda: list(DEFAULT_COLUMNS))
    # Whether the model writes for this project, or everything comes from rules.
    use_model: bool = True

    @model_validator(mode="after")
    def current_default_board(self) -> "Project":
        if [(c.id, c.name, c.limit) for c in self.columns] == _FIRST_COLUMNS:
            self.columns = list(DEFAULT_COLUMNS)
        return self

    def column_for(self, issue: "Issue") -> BoardColumn:
        """The column a story shows in: its own, if that is still a column of its
        state, else the first column of its state."""
        return next(
            (c for c in self.columns if c.id == issue.column and c.status is issue.status),
            next(c for c in self.columns if c.status is issue.status),
        )


class Integrations(BaseModel):
    """A project's connections to other services.

    Kept apart from Project because these are secrets: anyone holding the Slack
    webhook can post to the channel, and anyone with the GitHub secret can forge
    events. Project is sent to every member; this never leaves the server.
    """

    id: UUID  # the project's id
    slack_webhook_url: str | None = None
    github_secret: str | None = None
    # The client secret of a Sentry integration, which signs what Sentry sends.
    sentry_secret: str | None = None
    # A Slack app's signing secret, which signs its /standup commands.
    slack_signing_secret: str | None = None


class IntegrationStatus(BaseModel):
    slack_connected: bool
    github_connected: bool
    sentry_connected: bool = False
    slack_command_connected: bool = False
    # One-click connections this server can offer instead of pasting a secret.
    slack_oauth_available: bool = False
    github_oauth_available: bool = False


class SlackCommandConnect(BaseModel):
    signing_secret: str = Field(min_length=16, max_length=200)


class SlackLink(BaseModel):
    token: str = Field(min_length=1, max_length=2000)


class SentryConnect(BaseModel):
    client_secret: str = Field(min_length=16, max_length=200)


class SlackConnect(BaseModel):
    webhook_url: str = Field(max_length=300)

    @model_validator(mode="after")
    def check_host(self) -> "SlackConnect":
        # The server makes a request to this address. Anything but Slack's own
        # webhook host would let a lead aim it at internal services.
        parsed = urlsplit(self.webhook_url)
        path_parts = parsed.path.split("/")
        if (
            parsed.scheme != "https"
            or parsed.hostname != "hooks.slack.com"
            or parsed.port not in (None, 443)
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
            or len(path_parts) != 5
            or path_parts[1] != "services"
            or not all(path_parts[2:])
        ):
            raise ValueError("webhook_url must be a Slack incoming webhook address")
        return self


class RoleChange(BaseModel):
    role: Literal["lead", "member"]


class Organization(BaseModel):
    id: UUID = Field(default_factory=uuid4)
    name: str = Field(min_length=1, max_length=120)
    owner_id: UUID
    member_ids: list[UUID] = Field(default_factory=list)
    admin_ids: list[UUID] = Field(default_factory=list)
    finance_ids: list[UUID] = Field(default_factory=list)


class AccessChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lead: bool
    manager: bool
    reports_to: UUID | None = None


class OrganizationRoleChange(BaseModel):
    admin: bool
    finance: bool | None = None
    model_config = ConfigDict(extra="forbid")


class OrganizationAnnouncementCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # A client-generated ID makes an unconfirmed send safely retryable.
    id: UUID = Field(default_factory=uuid4)
    title: str = Field(min_length=1, max_length=140)
    message: str = Field(min_length=1, max_length=5000)

    @model_validator(mode="after")
    def meaningful_text(self):
        self.title, self.message = self.title.strip(), self.message.strip()
        if not self.title or not self.message:
            raise ValueError("Write a title and message")
        return self


class OrganizationAnnouncement(OrganizationAnnouncementCreate):
    organization_id: UUID
    author_id: UUID | None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class OrganizationEventCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID = Field(default_factory=uuid4)
    title: str = Field(min_length=1, max_length=140)
    description: str = Field(default="", max_length=3000)
    location: str = Field(default="", max_length=500)
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    timezone: str = Field(default="UTC", max_length=64)
    audience: Literal["organization", "selected"] = "organization"
    attendee_ids: list[UUID] = Field(default_factory=list, max_length=1000)

    @model_validator(mode="after")
    def valid_event(self):
        self.title = self.title.strip()
        if not self.title:
            raise ValueError("Write an event title")
        _check_timezone(self.timezone)
        self.starts_at, self.ends_at = self.starts_at.astimezone(UTC), self.ends_at.astimezone(UTC)
        if not timedelta(0) < self.ends_at - self.starts_at <= timedelta(days=7):
            raise ValueError("Event end must follow its start, within seven days")
        if len(set(self.attendee_ids)) != len(self.attendee_ids):
            raise ValueError("Choose each attendee once")
        if (
            self.audience == "selected"
            and not self.attendee_ids
            and not hasattr(self, "invited_ids")
        ):
            raise ValueError("Choose at least one attendee")
        if self.audience == "organization" and self.attendee_ids:
            raise ValueError("Organization events select their audience automatically")
        return self


class OrganizationEvent(OrganizationEventCreate):
    organization_id: UUID
    booked_by: UUID | None
    # Freeze the audience at booking; joining the org does not silently invite someone.
    invited_ids: list[UUID] = Field(default_factory=list)
    responses: dict[str, Literal["accepted", "tentative", "declined"]] = Field(default_factory=dict)
    cancelled_at: datetime | None = None
    cancelled_by: UUID | None = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    revision: int = Field(default=0, ge=0)
    updated_at: datetime | None = None


class OrganizationEventResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    response: Literal["accepted", "tentative", "declined"]
    expected_revision: int | None = Field(default=None, ge=0)


class OwnershipTransfer(BaseModel):
    member_id: UUID
    # Ownership controls deletion, access and company records. A session left
    # open on a shared machine is not sufficient proof for this action.
    password: str = Field(min_length=1, max_length=200)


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


class TwoFactorChallenge(BaseModel):
    """The password was right; now the code from the authenticator app."""

    two_factor: bool = True
    challenge: str


class TwoFactorCode(BaseModel):
    code: str = Field(min_length=6, max_length=20)


class TwoFactorEnable(TwoFactorCode):
    password: str = Field(min_length=1, max_length=200)


class TwoFactorAnswer(TwoFactorCode):
    challenge: str = Field(min_length=1, max_length=2000)


class TwoFactorSetup(BaseModel):
    secret: str
    link: str


class TwoFactorDisable(TwoFactorCode):
    password: str = Field(min_length=1, max_length=200)


# A photo is resized in the browser before it is sent: 128px square fits easily.
AVATAR_LENGTH = 60_000
# Pictures only, and only the kinds a browser shows without scripting, so a
# photo can go straight into an img tag.
AVATAR = r"^(data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2})?$"


class MemberCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: EmailStr
    capacity_hours_per_day: float = Field(default=8, gt=0, le=24)
    # Free text: "React, design systems" or "Postgres, data pipelines". The
    # planner matches stories against it.
    skills: str = Field(default="", max_length=300)
    # Their GitHub username, to match the author of a merged pull request.
    github_login: str = Field(default="", max_length=100)
    # Their Slack user id, linked the first time they use /standup.
    slack_user_id: str = Field(default="", max_length=40)
    # What they do, as the team would say it: "Engineering Lead".
    title: str = Field(default="", max_length=60)
    # Their photo, small, as a data URL. Empty shows their initials.
    avatar: str = Field(default="", max_length=AVATAR_LENGTH, pattern=AVATAR)


class MemberUpdate(BaseModel):
    capacity_hours_per_day: float | None = Field(default=None, gt=0, le=24)
    skills: str | None = Field(default=None, max_length=300)
    github_login: str | None = Field(default=None, max_length=100)
    title: str | None = Field(default=None, max_length=60)
    # Only the person themselves sets their photo. Empty takes it away.
    avatar: str | None = Field(default=None, max_length=AVATAR_LENGTH, pattern=AVATAR)
    # An update carrying a field this does not know is refused rather than
    # answered 200 with nothing changed -- which is how moving a story into a
    # sprint went unnoticed: the field was dropped and the reply said success.
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def reject_null_changes(self):
        if any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Profile fields cannot be null. Use an empty string to clear text.")
        return self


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


class SprintCreation(SprintCreate):
    operation_id: UUID | None = None


class SprintUpdate(BaseModel):
    expected_version: int | None = Field(default=None, ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    goal: str | None = Field(default=None, max_length=200)
    start_date: date | None = None
    # An update carrying a field this does not know is refused rather than
    # answered 200 with nothing changed -- which is how moving a story into a
    # sprint went unnoticed: the field was dropped and the reply said success.
    model_config = ConfigDict(extra="forbid")

    end_date: date | None = None
    committed_story_points: int | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def reject_null_changes(self):
        if any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Sprint fields cannot be null. Use an empty goal to clear it.")
        return self


class SprintClose(BaseModel):
    """Where unfinished work goes when the sprint ends.

    None returns it to the backlog, which is where work waits when no next
    sprint exists yet.
    """

    carry_over_to: UUID | None = None
    operation_id: UUID | None = None


class SprintCloseReport(BaseModel):
    sprint: "Sprint"
    delivered_story_points: int
    carried_story_points: int
    carried_titles: list[str]
    carried_to: str | None


class SprintCapacitySnapshot(BaseModel):
    """Non-identifying capacity facts frozen when a sprint closes."""

    member_id: UUID
    working_days: int
    holiday_days: float
    available_hours: float
    meeting_hours: float = 0
    focus_hours: float = 0


class Sprint(SprintCreate):
    version: int = Field(default=1, ge=1)
    id: UUID = Field(default_factory=uuid4)
    # Set when the sprint is closed. A closed sprint is history: its stories
    # stop moving and it no longer counts as the active one.
    closed_at: datetime | None = None
    # Capacity facts are frozen at closure. Identity still resolves live so account
    # deletion and offboarding do not leave private profile data in old sprints.
    closed_capacity: list[SprintCapacitySnapshot] = Field(default_factory=list)
    # Stories still open at closure, which moved on to the next sprint or the
    # backlog. Without them a closed sprint read "0 of 0 stories" and its
    # retrospective forgot the work it did not finish.
    carried_issue_ids: list[UUID] = Field(default_factory=list)
    project_id: UUID


class HolidayCreate(BaseModel):
    # Null books it for the whole team: a public holiday, an offsite. Required
    # either way, so forgetting it cannot silently take everyone's day away.
    member_id: UUID | None
    start_date: date
    end_date: date
    reason: str = Field(default="Holiday", max_length=120)
    # Half of one day, for an appointment or a short day. Single days only.
    half_day: bool = False

    @model_validator(mode="after")
    def check_dates(self) -> "HolidayCreate":
        if self.end_date < self.start_date:
            raise ValueError("end_date must be on or after start_date")
        if self.half_day and self.end_date != self.start_date:
            raise ValueError("a half day must start and end on the same day")
        return self


class Holiday(HolidayCreate):
    id: UUID = Field(default_factory=uuid4)
    # A team-wide holiday has no member to reach its project through.
    project_id: UUID | None = None
    source: Literal["project", "organization", "availability"] = "project"


class LeaveRequestCreate(HolidayCreate):
    id: UUID = Field(default_factory=uuid4)


class LeaveRequest(LeaveRequestCreate):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    status: Literal["pending", "approved", "declined", "cancelled"] = "pending"
    decided_by: UUID | None = None
    decided_at: datetime | None = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class LeaveDecision(BaseModel):
    decision: Literal["approve", "decline"]


class RecognitionCreate(BaseModel):
    member_id: UUID
    message: str = Field(min_length=1, max_length=600)
    kind: Literal["impact", "craft", "collaboration"] = "impact"


class Recognition(RecognitionCreate):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    author_id: UUID
    shared: bool = False
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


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
    # The story the time was spent on, when a timer logged it. Its hours count
    # toward a point's cost once that story is finished, at the story's points.
    issue_id: UUID | None = None


class Timer(BaseModel):
    """Someone's running (or paused) timer on a story. One each, keyed by person."""

    id: UUID  # the person's id
    project_id: UUID
    issue_id: UUID
    run_id: UUID | None = None
    version: int = Field(default=1, ge=1)
    # When the current run began; None while paused.
    started_at: datetime | None = None
    # Seconds already run before it, across pauses.
    banked: float = 0
    # Kept across a failed stop so retrying cannot create a second hours log.
    work_log_id: UUID | None = None
    settling: bool = False

    @model_validator(mode="after")
    def legacy_run(self):
        if self.run_id is None:
            from uuid import NAMESPACE_URL, uuid5

            self.run_id = uuid5(NAMESPACE_URL, f"arc:legacy-timer:{self.id}:{self.issue_id}")
        return self

    def elapsed(self, now: datetime) -> float:
        return self.banked + ((now - self.started_at).total_seconds() if self.started_at else 0)


class TimerAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID | None = None
    expected_run_id: UUID | None = None
    expected_version: int | None = Field(default=None, ge=1)


class TimerStart(TimerAction):
    issue_id: UUID


class TimerView(BaseModel):
    issue_id: UUID
    project_id: UUID
    label: str
    running: bool
    elapsed_seconds: int
    run_id: UUID
    version: int
    settling: bool = False


class TimerStopped(BaseModel):
    logged_hours: float
    label: str


class TimerSettlement(BaseModel):
    id: UUID  # run id, not the person's id
    project_id: UUID
    actor_id: UUID
    result: TimerStopped


class MemberSprintSummary(BaseModel):
    member_id: UUID
    member_name: str
    working_days: int
    holiday_days: float
    available_hours: float
    meeting_hours: float = 0
    focus_hours: float = 0
    hours_worked: float
    story_points_completed: int
    utilization_percent: float
    # True for someone who has left the project but worked in this sprint. Their
    # work stays in the record; they have no capacity to measure it against.
    former: bool = False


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
    # The configured model ID when written by a model; "rules" when unavailable.
    generated_by: str


class AssignmentAlternative(BaseModel):
    assignee_id: UUID
    assignee_name: str
    reason: str = Field(max_length=140)
    confidence: Literal["high", "medium", "low"] = "low"
    match_evidence: list[str] = Field(default_factory=list, max_length=2)


class PlannedAssignment(BaseModel):
    issue_id: UUID
    title: str
    story_points: int
    estimated_hours: float
    assignee_id: UUID
    assignee_name: str
    reason: str
    # The model must expose why it made a people decision. These are advisory,
    # never authorization to assign: the lead still reviews and accepts.
    confidence: Literal["high", "medium", "low"] = "low"
    match_evidence: list[str] = Field(default_factory=list, max_length=3)
    alternatives: list[AssignmentAlternative] = Field(default_factory=list, max_length=2)
    expected_version: int | None = None


class UnplannedIssue(BaseModel):
    """A story the team has no room for. Surfaced, never silently dropped."""

    issue_id: UUID
    title: str
    story_points: int
    reason: str
    expected_version: int | None = None


class WorkloadRow(BaseModel):
    member_id: UUID
    member_name: str
    holiday_days: float
    available_hours: float
    # Work this person already owned before planning ran. The planner counts it
    # but cannot move it unless asked to rebalance, so it is reported separately:
    # otherwise a pre-existing overload looks like the plan's doing.
    existing_hours: float
    current_hours: float = 0
    assigned_hours: float
    assigned_points: int
    utilization_percent: float
    over_capacity: bool


class AssignmentPlan(BaseModel):
    sprint_id: UUID
    revision: str = ""
    # The share of each person's hours the plan deliberately left free.
    headroom_percent: int
    # The configured model ID when it estimated and matched; "rules" when the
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
    expected_version: int | None = Field(default=None, ge=1)


class PlanSuggestion(BaseModel):
    """The recommendation a lead reviewed, retained only as decision evidence."""

    issue_id: UUID
    story_points: int = Field(ge=0)
    assignee_id: UUID
    confidence: Literal["high", "medium", "low"] = "low"


class PlanApproval(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: str = Field(min_length=64, max_length=64)
    assignments: list[PlanApply] = Field(min_length=1, max_length=500)
    suggestions: list[PlanSuggestion] = Field(default_factory=list, max_length=500)
    allow_over_capacity: bool = False
    operation_id: UUID | None = None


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
    # What they wrote in their journal since the last standup, if they shared it.
    noted: list[str] = Field(default_factory=list)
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


class FinishChance(BaseModel):
    """How likely the sprint's open work is done by its last day, from replaying
    the team's own days again and again."""

    probability: int | None  # percent; None when there is too little history
    remaining_points: int
    days_left: int
    # When half, and when 85 of every hundred, of the replays had finished.
    likely_by: date | None = None
    safe_by: date | None = None
    days_sampled: int
    note: str = ""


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
    finish_chance: FinishChance | None = None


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


class PlanFeedbackItem(BaseModel):
    issue_id: UUID
    suggested_owner_id: UUID
    suggested_points: int = Field(ge=0)
    # Preserve what the planner claimed so later reviews can test whether its
    # confidence language is calibrated. Older records predate this field and
    # are deliberately treated as low-evidence rather than guessed.
    confidence: Literal["high", "medium", "low"] = "low"
    applied_owner_id: UUID | None = None
    applied_points: int | None = Field(default=None, ge=0)


class PlanFeedbackCounts(BaseModel):
    """What a lead changed while reviewing one planner proposal.

    These are decision counts, not a quality score: an accepted suggestion can
    still turn out poorly once the sprint is under way.
    """

    sprint_name: str = Field(min_length=1, max_length=120)
    sprint_id: UUID | None = None
    accepted_unchanged: int = Field(ge=0)
    owner_changes: int = Field(ge=0)
    estimate_changes: int = Field(ge=0)
    rejected: int = Field(ge=0)
    items: list[PlanFeedbackItem] = Field(default_factory=list, max_length=500)


class PlanOutcomeCounts(BaseModel):
    sprint_name: str = Field(min_length=1, max_length=120)
    sprint_id: UUID
    reviewed_suggestions: int = Field(ge=0)
    completed: int = Field(ge=0)
    carried_over: int = Field(ge=0)
    reassigned_after_review: int = Field(ge=0)
    estimate_changed_after_review: int = Field(ge=0)


class Memory(MemoryCreate):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    # None when the product recorded it itself, from a sprint closing or a plan.
    author_id: UUID | None = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    # Only product-recorded planner events set this. Keeping it off
    # MemoryCreate prevents a person from forging planner telemetry.
    plan_feedback: PlanFeedbackCounts | None = None
    plan_outcome: PlanOutcomeCounts | None = None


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
    # Shown to the team in that day's standup. Reviews stay private either way.
    shared: bool = True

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


class GoalCreate(BaseModel):
    """Something a person means to do in a period, set so the review can speak to it."""

    period: str = Field(max_length=7, pattern=r"^\d{4}(-(Q[1-4]|H[12]))?$")
    text: str = Field(min_length=1, max_length=280)

    @model_validator(mode="after")
    def strip(self) -> "GoalCreate":
        self.text = self.text.strip()
        if not self.text:
            raise ValueError("text must not be blank")
        return self


class Goal(GoalCreate):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    member_id: UUID
    created_by: UUID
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
    working_days: float
    leave_days: float
    stories_completed: int
    points_completed: int
    hours_logged: float
    completed_titles: list[str]
    # Written. Empty without a model, when the record below is the review.
    summary: str
    developer: str = ""
    team_player: str = ""
    highlights: list[str] = Field(default_factory=list)
    # Goals set for any period overlapping this one, and what the record says
    # about each. Empty without goals or without a model.
    goals: list[Goal] = Field(default_factory=list)
    against_goals: str = ""
    generated_by: str
    entries: list[WorkEntry]


class SavedReview(BaseModel):
    """A review kept for a one-to-one, with what both sides wrote about it."""

    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    member_id: UUID
    period: str
    # As it stood when saved, so a journal edited later does not rewrite a
    # review that has already been talked through.
    review: WorkReview
    self_review: str = ""
    lead_comment: str = ""
    lead_comment_by: UUID | None = None
    manager_draft: str = ""
    manager_draft_by: UUID | None = None
    feedback_version: int = 0
    published_at: datetime | None = None
    feedback_history: list[dict] = Field(default_factory=list)
    saved_by: UUID
    saved_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class Session(BaseModel):
    """A sign-in on one device, kept so it can be seen and ended on its own."""

    id: UUID = Field(default_factory=uuid4)
    # The token's own session id: what signing that device out revokes.
    sid: str
    user_id: UUID
    # "Chrome on macOS", read from the browser that signed in.
    device: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    # The account's token version at sign-in: signing out everywhere ends it.
    version: str = "1"


class SessionView(BaseModel):
    id: UUID
    device: str
    created_at: datetime
    current: bool


class OneOnOneCreate(BaseModel):
    """A one-to-one booked with someone: when, and where it happens."""

    at: AwareDatetime
    where: str = Field(default="", max_length=80)


class OneOnOne(OneOnOneCreate):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    member_id: UUID
    booked_by: UUID


class ReviewNotes(BaseModel):
    self_review: str | None = Field(default=None, max_length=4000)
    lead_comment: str | None = Field(default=None, max_length=4000)


class ReviewCounts(BaseModel):
    """One person's row in a team review: counted, never judged."""

    member_id: UUID
    member_name: str
    entries_logged: int
    days_logged: int
    working_days: float
    leave_days: float
    stories_completed: int
    points_completed: int
    hours_logged: float


class SprintOutcome(BaseModel):
    name: str
    end_date: date
    committed: int
    delivered: int


class TeamReview(BaseModel):
    """A period of the whole team's work, for its lead."""

    period: str
    start: date
    end: date
    people: list[ReviewCounts]
    sprints: list[SprintOutcome]
    stories_completed: int
    points_completed: int
    hours_logged: float
    summary: str
    delivery: str = ""
    collaboration: str = ""
    highlights: list[str] = Field(default_factory=list)
    generated_by: str


class Activity(BaseModel):
    """Something that happened in a project, recorded where every teammate can see it."""

    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    actor_id: UUID | None = None
    message: str = Field(max_length=300)
    tone: Literal["neutral", "success", "warning"] = "neutral"
    at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class AccountDeletion(BaseModel):
    # Asked for again: a session left open on a shared machine should not be
    # enough to erase someone's account.
    password: str = Field(min_length=1, max_length=200)


class GitHubConnection(BaseModel):
    """Shown once, when the webhook is set up. The secret is not readable again."""

    secret: str
    webhook_path: str


class ImportRequest(BaseModel):
    # A Jira or Trello CSV export, pasted or read from a file by the browser.
    csv: str = Field(min_length=1, max_length=2_000_000)
    dry_run: bool = True


class ImportedRow(BaseModel):
    title: str
    description: str = ""
    issue_type: IssueType = IssueType.STORY
    priority: Priority = Priority.MEDIUM
    story_points: int = 0
    status: WorkStatus = WorkStatus.TODO
    assignee_id: UUID | None = None
    assignee_name: str = ""
    labels: Labels = Field(default_factory=list)
    sprint_id: UUID | None = None
    sprint_name: str = ""
    completed_on: date | None = None


class ImportPreview(BaseModel):
    rows: list[ImportedRow]
    warnings: list[str]
    imported: int = 0


class SprintTotals(BaseModel):
    sprint_id: UUID
    stories: int = 0
    done_stories: int = 0
    delivered_points: int = 0
    # What a closed sprint left unfinished, moved on at close: see carried_out.
    carried_stories: int = 0
    carried_points: int = 0


class SustainabilitySprint(BaseModel):
    """Visible workload shape for one person in one sprint, never a performance score."""

    sprint_id: UUID
    member_id: UUID
    utilization_percent: float
    story_count: int
    workstreams: int
    maintenance_points: int


class ProjectHistory(BaseModel):
    """Every sprint reduced to the few numbers the history views draw."""

    sprints: list[SprintTotals]
    # Hours logged across every sprint, by member id -- people who have since
    # left included, since the total counts their hours too.
    hours_by_member: dict[UUID, float]
    sustainability: list[SustainabilitySprint] = Field(default_factory=list)


class CommentCreate(BaseModel):
    text: str = Field(min_length=1, max_length=4000)

    @model_validator(mode="after")
    def check(self) -> "CommentCreate":
        self.text = self.text.strip()
        if not self.text:
            raise ValueError("text must not be blank")
        return self


class CommentPost(CommentCreate):
    """A retryable comment request; old clients may omit the operation id."""

    operation_id: UUID | None = None


class Comment(CommentCreate):
    """A line of discussion on a story."""

    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    issue_id: UUID
    # None once whoever wrote it deletes their account. The discussion is the
    # team's record of why a story went the way it did, so it stays.
    author_id: UUID | None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    # Who it @mentions, worked out once when it is written: they are told, and
    # the page shows their name as a mention.
    mentions: list[UUID] = Field(default_factory=list)


class IssueWithComments(Issue):
    """A story as the board shows it: how much has been said on it, and why it
    is at risk, if it is."""

    comment_count: int = 0
    risk: str | None = None


class CommentView(Comment):
    # Resolved when read rather than stored, so a name is never left behind in
    # the comment itself for account deletion to go looking for.
    author_name: str


class NotificationKind(StrEnum):
    COMMENT = "comment"  # on a story of yours
    MENTION = "mention"
    REPLY = "reply"  # on a story you had spoken on
    ASSIGNED = "assigned"


class Notification(BaseModel):
    """Something that happened to you, kept in the app whether or not it was
    also emailed -- without an email provider this is the only way anyone is told."""

    id: UUID = Field(default_factory=uuid4)
    user_id: UUID
    project_id: UUID
    issue_id: UUID
    kind: NotificationKind
    title: str
    excerpt: str = ""
    read: bool = False
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class NotificationInbox(BaseModel):
    unread: int
    items: list[Notification]


class NotificationsRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Which to mark read. Left out, every one of yours is.
    ids: list[UUID] | None = None


class AssistantQuestion(BaseModel):
    question: str = Field(min_length=1, max_length=1000)
    # The conversation so far, so "and who else?" means something.
    history: list[MemoryTurn] = Field(default_factory=list, max_length=6)


class AssistantSource(BaseModel):
    """A story the answer names, so the reader can open it."""

    issue_id: UUID
    label: str


class ProposedAction(BaseModel):
    """A change the assistant suggests. Never made by it: a person applies it."""

    kind: Literal["reassign", "create_story"]
    summary: str
    issue_id: UUID | None = None
    assignee_id: UUID | None = None
    title: str | None = None
    description: str = ""
    story_points: int | None = None


class AssistantAnswer(BaseModel):
    answer: str
    sources: list[AssistantSource]
    actions: list[ProposedAction]
    generated_by: str


class StoryIdea(BaseModel):
    idea: str = Field(min_length=1, max_length=500)


class OwnerCandidate(BaseModel):
    member_id: UUID
    member_name: str
    confidence: Literal["high", "medium", "low"] = "low"
    reason: str
    evidence: list[str] = Field(default_factory=list, max_length=3)


class StoryDraft(BaseModel):
    title: str
    description: str = ""
    acceptance: list[str] = Field(default_factory=list)
    story_points: int = 0
    issue_type: IssueType = IssueType.STORY
    required_skills: list[str] = Field(default_factory=list, max_length=6)
    risks: list[str] = Field(default_factory=list, max_length=5)
    estimate_evidence: list[str] = Field(default_factory=list, max_length=4)
    owner_candidates: list[OwnerCandidate] = Field(default_factory=list, max_length=3)
    skill_gap: str = ""
    generated_by: str = "rules"


class StoryRef(BaseModel):
    issue_id: UUID
    label: str  # "ATL-12 Refund webhooks"


class LikelyDuplicate(BaseModel):
    stories: list[StoryRef]
    shared: list[str]  # the words their titles share, which is why they are here


class BacklogReview(BaseModel):
    """What in the backlog needs a person's attention before it can be planned."""

    duplicates: list[LikelyDuplicate]
    # Nothing but a title: no description, no checklist.
    unclear: list[StoryRef]
    unestimated: list[StoryRef]
    missing_acceptance: list[StoryRef] = Field(default_factory=list)
    oversized: list[StoryRef] = Field(default_factory=list)
    dependency_gaps: list[StoryRef] = Field(default_factory=list)
    skill_gaps: list[StoryRef] = Field(default_factory=list)
    checked: int  # how many stories were looked at


class EstimateProposal(BaseModel):
    issue_id: UUID
    label: str
    story_points: int
    # The issue revision used to prepare this proposal. Applying it to a newer
    # revision requires a fresh review rather than silently overwriting edits.
    expected_version: int = Field(ge=1)
    why: str = ""


class BacklogEstimates(BaseModel):
    estimates: list[EstimateProposal]
    generated_by: str
    note: str = ""


class StorySplit(BaseModel):
    parts: list[StoryDraft]
    generated_by: str
    # Said when there is nothing to show, rather than an empty list to guess at.
    note: str = ""


class SplitPart(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=4000)
    story_points: int = Field(default=0, ge=0, le=100)
    acceptance: list[Annotated[str, Field(min_length=1, max_length=200)]] = Field(
        default_factory=list,
        max_length=30,
    )

    @model_validator(mode="after")
    def clean_title(self):
        self.title = self.title.strip()
        if not self.title:
            raise ValueError("title must not be blank")
        self.acceptance = [text.strip() for text in self.acceptance]
        if any(not text for text in self.acceptance):
            raise ValueError("acceptance criteria must not be blank")
        return self


class SplitApply(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_id: UUID
    expected_version: int = Field(ge=1)
    parts: list[SplitPart] = Field(min_length=2, max_length=5)
    keep_original: bool = False


class SplitApplied(BaseModel):
    operation_id: UUID
    original_id: UUID
    kept_original: bool
    issues: list[Issue]


class MutationReceipt(BaseModel):
    """Committed result for a scoped retry. Stored in the same transaction."""

    id: UUID
    project_id: UUID
    actor_id: UUID
    kind: Literal[
        "plan",
        "split",
        "timer_start",
        "timer_pause",
        "timer_resume",
        "timer_stop",
        "triage_accept",
        "journal",
        "sprint_create",
        "sprint_close",
    ]
    fingerprint: str
    issues: list[Issue] = Field(default_factory=list)
    timer: TimerView | None = None
    stopped: TimerStopped | None = None
    work_entries: list[WorkEntry] = Field(default_factory=list)
    sprint: Sprint | None = None
    sprint_close: SprintCloseReport | None = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class MeetingNotes(BaseModel):
    notes: str = Field(min_length=1, max_length=20000)
    context: Literal["team", "private_1on1"] = "team"


class StoriesFromNotes(BaseModel):
    stories: list[StoryDraft]
    # Stories the notes described that the backlog already has, by label.
    already: list[str] = Field(default_factory=list)
    decisions: list[str] = Field(default_factory=list)
    follow_ups: list[str] = Field(default_factory=list)
    private: bool = False
    generated_by: str
    note: str = ""


class StakeholderUpdate(BaseModel):
    """A week's news for people outside the team, to edit and send."""

    subject: str
    body: str
    facts: list[str]
    generated_by: str


class TriageItem(BaseModel):
    """Something reported elsewhere -- a GitHub issue, a Sentry error -- waiting
    for a person to take it into the backlog, drafted as a story, or not."""

    id: UUID = Field(default_factory=uuid4)
    project_id: UUID
    source: Literal["github", "sentry"]
    external_id: str
    url: str = ""
    title: str
    body: str = ""
    # The story the model drafted from it. None while it is being written.
    draft: StoryDraft | None = None
    status: Literal["new", "accepted", "dismissed"] = "new"
    issue_id: UUID | None = None
    version: int = Field(default=1, ge=1)
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class TriageAccept(BaseModel):
    """The draft as the person left it. Anything omitted is taken as drafted."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    story_points: int | None = Field(default=None, ge=0, le=100)
    issue_type: IssueType | None = None
    description: str | None = Field(default=None, max_length=3800)
    acceptance: list[Annotated[str, Field(min_length=1, max_length=200)]] | None = Field(
        default=None, max_length=30
    )
    expected_version: int | None = Field(default=None, ge=1)
    operation_id: UUID | None = None

    @model_validator(mode="after")
    def clean_review(self):
        if self.title is not None:
            self.title = self.title.strip()
            if not self.title:
                raise ValueError("title must not be blank")
        if self.acceptance is not None:
            self.acceptance = [text.strip() for text in self.acceptance]
            if any(not text for text in self.acceptance):
                raise ValueError("acceptance criteria must not be blank")
        return self


class Retrospective(BaseModel):
    """A sprint looked back on: the facts, always; the reading of them, with a model."""

    sprint_id: UUID
    facts: list[str]
    went_well: list[str]
    to_improve: list[str]
    actions: list[str]
    generated_by: str


class ThreadSummary(BaseModel):
    summary: str
    decisions: list[str]
    generated_by: str


class Digest(BaseModel):
    """What happened in a project since you last looked."""

    count: int
    items: list[str]
    summary: str | None
    generated_by: str
