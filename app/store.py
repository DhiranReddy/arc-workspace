import re
from contextvars import ContextVar
from copy import deepcopy
from datetime import UTC, date, datetime, timedelta
from threading import RLock
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import HTTPException
from pymongo import IndexModel, MongoClient, ReturnDocument, timeout
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from .audit_context import context as audit_context
from .auth import ACCESS_TOKEN_DAYS
from .config import settings
from .models import (
    Activity,
    Attachment,
    Comment,
    Epic,
    Goal,
    Holiday,
    Integrations,
    Invitation,
    Issue,
    LeaveRequest,
    Member,
    Memory,
    MutationReceipt,
    Notification,
    OneOnOne,
    Organization,
    OrganizationAnnouncement,
    OrganizationEvent,
    Project,
    Recognition,
    SavedReview,
    Session,
    Sprint,
    Timer,
    TimerSettlement,
    TriageItem,
    WorkEntry,
    WorkLog,
)
from .workspace_models import WORKSPACE_COLLECTIONS

_memory_transaction = ContextVar("arc_memory_transaction", default=None)
_mongo_transaction = ContextVar("arc_mongo_transaction", default=None)


class MemoryStore:
    def __getattribute__(self, name):
        transaction = _memory_transaction.get()
        if transaction and transaction[0] is self and name in transaction[1]:
            return transaction[1][name]
        value = object.__getattribute__(self, name)
        if isinstance(value, dict) and not name.startswith("_"):
            # Readers take a consistent collection after an atomic commit.
            lock = object.__getattribute__(self, "_issue_lock")
            with lock:
                return object.__getattribute__(self, name)
        return value

    def __init__(self) -> None:
        for collection in WORKSPACE_COLLECTIONS:
            setattr(self, collection, {})
        self.members: dict[UUID, Member] = {}
        self.sprints: dict[UUID, Sprint] = {}
        self.holidays: dict[UUID, Holiday] = {}
        self.leave_requests: dict[UUID, LeaveRequest] = {}
        self.recognitions: dict[UUID, Recognition] = {}
        self.work_logs: dict[UUID, WorkLog] = {}
        self.issues: dict[UUID, Issue] = {}
        self.users: dict[UUID, dict[str, str]] = {}
        self.projects: dict[UUID, Project] = {}
        self.organizations: dict[UUID, Organization] = {}
        self.organization_announcements: dict[UUID, OrganizationAnnouncement] = {}
        self.organization_events: dict[UUID, OrganizationEvent] = {}
        self.invitations: dict[UUID, Invitation] = {}
        self.memories: dict[UUID, Memory] = {}
        self.work_entries: dict[UUID, WorkEntry] = {}
        self.activities: dict[UUID, Activity] = {}
        self.goals: dict[UUID, Goal] = {}
        self.saved_reviews: dict[UUID, SavedReview] = {}
        self.integrations: dict[UUID, Integrations] = {}
        self.comments: dict[UUID, Comment] = {}
        self.notifications: dict[UUID, Notification] = {}
        self.epics: dict[UUID, Epic] = {}
        self.attachments: dict[UUID, Attachment] = {}
        self.timers: dict[UUID, Timer] = {}
        self.timer_settlements: dict[UUID, TimerSettlement] = {}
        self.triage: dict[UUID, TriageItem] = {}
        self.one_on_ones: dict[UUID, OneOnOne] = {}
        self.sessions: dict[UUID, Session] = {}
        self.operations: dict[UUID, MutationReceipt] = {}
        # Keys of scheduled messages already sent, so none goes out twice.
        self.sent: dict[str, bool] = {}
        # The last story number handed out per project.
        self.counters: dict[UUID, int] = {}
        self._issue_lock = RLock()

    def _put(self, collection_name: str, record):
        """Single write path. MongoStore overrides this one method to persist."""
        with self._issue_lock:
            getattr(self, collection_name)[record.id] = record
        return record

    def workspace_records(self, collection: str, **query):
        if collection not in WORKSPACE_COLLECTIONS:
            raise ValueError("Unknown workspace collection")
        return [
            item
            for item in getattr(self, collection).values()
            if all(getattr(item, key) == value for key, value in query.items())
        ]

    def workspace_records_page(self, collection: str, offset: int, limit: int, **query):
        if collection not in WORKSPACE_COLLECTIONS:
            raise ValueError("Unknown workspace collection")
        rows = self.workspace_records(collection, **query)
        rows.sort(key=lambda row: str(row.id))
        return rows[offset : offset + limit], len(rows)

    def collection_page(
        self,
        collection: str,
        offset: int,
        limit: int,
        *,
        order: tuple[tuple[str, int], ...] = (("id", 1),),
        **query,
    ):
        """Bound a typed collection read before it reaches an API route."""
        if collection not in vars(self) or not isinstance(getattr(self, collection), dict):
            raise ValueError("Unknown Arc collection")

        def matches(row):
            for field, expected in query.items():
                actual = getattr(row, field)
                if not isinstance(expected, dict):
                    if actual != expected:
                        return False
                    continue
                for operator, operand in expected.items():
                    if operator == "$gte" and not actual >= operand:
                        return False
                    if operator == "$lte" and not actual <= operand:
                        return False
                    if operator not in {"$gte", "$lte"}:
                        raise ValueError(f"Unsupported page operator: {operator}")
            return True

        rows = [row for row in getattr(self, collection).values() if matches(row)]
        for field, direction in reversed(order):
            rows.sort(key=lambda row: getattr(row, field), reverse=direction < 0)
        return rows[offset : offset + limit], len(rows)

    def sum_workspace_payload_bytes(self, collection: str, *, exclude_id=None, **query) -> int:
        """Count payload bytes without materializing payload-bearing records."""
        rows = self.workspace_records(collection, **query)
        total = 0
        for row in rows:
            if exclude_id is not None and row.id == exclude_id:
                continue
            size = getattr(row, "size_bytes", 0)
            total += size or (len(row.data) // 4 * 3 - (len(row.data) - len(row.data.rstrip("="))))
        return total

    def save_workspace_record(self, collection: str, record):
        model = WORKSPACE_COLLECTIONS[collection]
        return self._put(collection, model.model_validate(record))

    def reserve_ai_usage(
        self, scope_id: UUID, scope_type: str, input_chars: int, max_output_tokens: int
    ):
        """Atomically reserve a bounded AI allowance for a scope's UTC day.

        Reservations use the caller's maximum output request, not provider
        pricing telemetry, so an absent/malformed provider usage report can
        never let a scope exceed its configured ceiling.
        """
        from .workspace_models import AiUsage

        day = datetime.now(UTC).date().isoformat()
        record_id = uuid5(NAMESPACE_URL, f"arc:ai-usage:{scope_type}:{scope_id}:{day}")
        reserved_tokens = max(1, (input_chars + 3) // 4) + max_output_tokens

        def apply():
            rows = self.workspace_records("ai_usage", id=record_id)
            row = (
                rows[0]
                if rows
                else AiUsage(id=record_id, scope_id=scope_id, scope_type=scope_type, day=day)
            )
            if row.requests + 1 > settings.ai_scope_daily_requests:
                raise HTTPException(
                    status_code=429,
                    detail="This workspace has reached its daily AI request allowance.",
                    headers={"Retry-After": "3600"},
                )
            if row.reserved_tokens + reserved_tokens > settings.ai_scope_daily_reserved_tokens:
                raise HTTPException(
                    status_code=429,
                    detail="This workspace has reached its daily AI token allowance.",
                    headers={"Retry-After": "3600"},
                )
            row.requests += 1
            row.reserved_tokens += reserved_tokens
            row.input_chars += input_chars
            row.updated_at = datetime.now(UTC)
            return self.save_workspace_record("ai_usage", row)

        return self.atomic(apply)

    def settle_ai_usage(
        self, scope_id: UUID, scope_type: str, success: bool, elapsed: float
    ) -> None:
        """Persist outcome-only metrics; prompts and answers are never retained."""
        from .workspace_models import AiUsage

        day = datetime.now(UTC).date().isoformat()
        record_id = uuid5(NAMESPACE_URL, f"arc:ai-usage:{scope_type}:{scope_id}:{day}")

        def apply():
            rows = self.workspace_records("ai_usage", id=record_id)
            if not rows:
                return
            row: AiUsage = rows[0]
            if success:
                row.successes += 1
            else:
                row.fallbacks += 1
            row.total_latency_ms += max(0, round(elapsed * 1000))
            row.updated_at = datetime.now(UTC)
            self.save_workspace_record("ai_usage", row)

        self.atomic(apply)

    def recent_audit_events(self, organization_id: UUID, limit=100):
        return sorted(
            self.workspace_records("audit_events", organization_id=organization_id),
            key=lambda event: event.at,
            reverse=True,
        )[:limit]

    def atomic(self, callback):
        """Stage isolated changes; publish all collections only after success."""
        active = _memory_transaction.get()
        if active and active[0] is self:
            return callback()
        with self._issue_lock:
            staged = {
                key: deepcopy(value)
                for key, value in vars(self).items()
                if isinstance(value, dict) and not key.startswith("_")
            }
            token = _memory_transaction.set((self, staged))
            try:
                result = callback()
                for key, value in staged.items():
                    object.__setattr__(self, key, value)
                return result
            finally:
                _memory_transaction.reset(token)

    def add_member(self, member: Member) -> Member:
        return self._put("members", member)

    def add_sprint(self, sprint: Sprint) -> Sprint:
        return self._put("sprints", sprint)

    def save_sprint(self, sprint: Sprint) -> Sprint:
        return self._put("sprints", sprint)

    def add_holiday(self, holiday: Holiday) -> Holiday:
        return self._put("holidays", holiday)

    def save_leave_request(self, request: LeaveRequest) -> LeaveRequest:
        return self._put("leave_requests", request)

    def get_leave_request(self, request_id: UUID) -> LeaveRequest | None:
        return self.leave_requests.get(request_id)

    def get_project_leave_requests(self, project_id: UUID) -> list[LeaveRequest]:
        return [
            request for request in self.leave_requests.values() if request.project_id == project_id
        ]

    def get_project_leave_requests_page(
        self, project_id: UUID, visible_member_ids: set[UUID], offset: int, limit: int
    ) -> tuple[list[LeaveRequest], int]:
        rows = sorted(
            (
                request
                for request in self.get_project_leave_requests(project_id)
                if request.member_id in visible_member_ids
            ),
            key=lambda request: (request.created_at, request.id),
            reverse=True,
        )

        return rows[offset : offset + limit], len(rows)

    def save_recognition(self, recognition: Recognition) -> Recognition:
        return self._put("recognitions", recognition)

    def get_recognition(self, recognition_id: UUID) -> Recognition | None:
        return self.recognitions.get(recognition_id)

    def get_project_recognitions(self, project_id: UUID) -> list[Recognition]:
        return [item for item in self.recognitions.values() if item.project_id == project_id]

    def get_project_recognitions_page(
        self, project_id: UUID, actor_id: UUID, offset: int, limit: int
    ) -> tuple[list[Recognition], int]:
        rows = sorted(
            (
                item
                for item in self.get_project_recognitions(project_id)
                if item.shared or actor_id in (item.member_id, item.author_id)
            ),
            key=lambda item: (item.created_at, item.id),
            reverse=True,
        )
        return rows[offset : offset + limit], len(rows)

    def add_work_log(self, work_log: WorkLog) -> WorkLog:
        return self._put("work_logs", work_log)

    def add_issue(self, issue: Issue) -> Issue:
        with self._issue_lock:
            if not issue.number:
                issue.number = self.next_issue_number(issue.project_id)
            return self._put("issues", issue)

    def project_issue_count(self, project_id: UUID) -> int:
        return sum(issue.project_id == project_id for issue in self.issues.values())

    def next_issue_number(self, project_id: UUID) -> int:
        """The project's next story number, handed out once.

        A counter rather than a scan of what exists: two stories created in the
        same instant were both taking the highest number plus one, so a team
        importing a backlog could end up with two ATL-12s.
        """
        counter = self.counters.get(project_id) or self._highest_issue_number(project_id)
        self.counters[project_id] = counter + 1
        return counter + 1

    def delete_project_counter(self, project_id: UUID) -> None:
        """Discard the per-project story-number allocator with its project."""
        self.counters.pop(project_id, None)

    def _highest_issue_number(self, project_id: UUID) -> int:
        """Where the counter starts for a project that predates it."""
        return max((issue.number for issue in self.get_project_issues_by_id(project_id)), default=0)

    def get_project_issues_by_id(self, project_id: UUID) -> list[Issue]:
        return [issue for issue in self.issues.values() if issue.project_id == project_id]

    def save_issue(self, issue: Issue) -> Issue:
        with self._issue_lock:
            return self._put("issues", issue)

    def compare_and_save_issue(self, issue: Issue, version: int) -> Issue | None:
        """Save an isolated edit only if the version read is still current."""
        with self._issue_lock:
            current = self.get_issue(issue.id)
            if current is None or current.version != version:
                return None
            issue.version = version + 1
            return self._put("issues", issue)

    def get_issue(self, issue_id: UUID) -> Issue | None:
        return self.issues.get(issue_id)

    def get_mutation(self, operation_id: UUID) -> MutationReceipt | None:
        return self.operations.get(operation_id)

    def save_mutation(self, receipt: MutationReceipt) -> MutationReceipt:
        return self._put("operations", receipt.model_copy(deep=True))

    def get_sprint_issues(self, sprint_id: UUID) -> list[Issue]:
        return [
            issue
            for issue in self.issues.values()
            if issue.sprint_id == sprint_id and not issue.split_into
        ]

    def get_sprint(self, sprint_id: UUID) -> Sprint | None:
        return self.sprints.get(sprint_id)

    def get_project_holidays(self, project: Project) -> list[Holiday]:
        """Everyone's own leave, and the holidays booked for this whole team."""
        local = [
            holiday
            for holiday in self.holidays.values()
            if (project.access_policy == 1 or holiday.project_id == project.id)
            and (
                holiday.member_id in project.member_ids
                or (holiday.member_id is None and holiday.project_id == project.id)
            )
        ]
        from .time_off import inherited_holidays

        inherited = inherited_holidays(
            self, project, self.get_personal_holidays(project.member_ids)
        )
        # Legacy policy already includes global personal holidays; keep those
        # records once while still adding organization-wide calendar dates.
        if project.access_policy == 1:
            inherited = [row for row in inherited if row.source == "organization"]
        return local + inherited

    def get_personal_holidays(self, member_ids):
        return [row for row in self.holidays.values() if row.member_id in member_ids]

    def get_sprint_work_logs(self, sprint: Sprint) -> list[WorkLog]:
        return [log for log in self.work_logs.values() if log.sprint_id == sprint.id]

    def get_project_issues(self, project: Project) -> list[Issue]:
        return [
            issue
            for issue in self.issues.values()
            if issue.project_id == project.id and not issue.split_into
        ]

    def get_project_issues_page(
        self,
        project_id: UUID,
        project_key: str,
        offset: int,
        limit: int,
        *,
        assignee_id: UUID | None = None,
        completed_since: date | None = None,
        query_text: str | None = None,
    ) -> tuple[list[Issue], int]:
        issues = [
            item
            for item in self.get_project_issues_by_id(project_id)
            if not item.split_into
            and (assignee_id is None or item.assignee_id == assignee_id)
            and (
                completed_since is None
                or (item.completed_on is not None and item.completed_on >= completed_since)
            )
        ]
        if query_text and query_text.strip():
            needle = query_text.strip().lower()

            def rank(issue: Issue) -> int | None:
                if issue.number and needle in (
                    f"{project_key.lower()}-{issue.number}",
                    str(issue.number),
                ):
                    return 0
                if needle in issue.title.lower():
                    return 1
                if needle in issue.description.lower():
                    return 2
                return None

            ranked = [(rank(issue), issue) for issue in issues]
            issues = [
                issue
                for score, issue in sorted(
                    (pair for pair in ranked if pair[0] is not None),
                    key=lambda pair: (pair[0], -pair[1].number, str(pair[1].id)),
                )
            ]
        else:
            issues.sort(key=lambda issue: (issue.number, str(issue.id)))
        return issues[offset : offset + limit], len(issues)

    def get_backlog(self, project_id: UUID) -> list[Issue]:
        """Stories collected but not yet scheduled into a sprint."""
        return [
            issue
            for issue in self.issues.values()
            if issue.project_id == project_id and issue.sprint_id is None and not issue.split_into
        ]

    def get_backlog_page(
        self,
        project_id: UUID,
        offset: int,
        limit: int,
        *,
        epic_id: UUID | None = None,
        without_epic: bool = False,
        label: str | None = None,
    ) -> tuple[list[Issue], int]:
        rows = [
            issue
            for issue in self.get_backlog(project_id)
            if (epic_id is None or issue.epic_id == epic_id)
            and (not without_epic or issue.epic_id is None)
            and (label is None or label.lower() in issue.labels)
        ]
        rows.sort(key=lambda issue: (issue.order, issue.id))
        return rows[offset : offset + limit], len(rows)

    def get_project_work_logs(self, project: Project) -> list[WorkLog]:
        sprint_ids = {
            sprint.id for sprint in self.sprints.values() if sprint.project_id == project.id
        }
        return [log for log in self.work_logs.values() if log.sprint_id in sprint_ids]

    def get_project_work_logs_page(
        self, project: Project, offset: int, limit: int
    ) -> tuple[list[WorkLog], int]:
        rows = sorted(
            self.get_project_work_logs(project),
            key=lambda log: (log.logged_at, log.id),
            reverse=True,
        )
        return rows[offset : offset + limit], len(rows)

    def find_user_by_email(self, email: str) -> dict[str, str] | None:
        return deepcopy(
            next((user for user in self.users.values() if user["email"] == email.lower()), None)
        )

    def get_user(self, user_id: UUID) -> dict[str, str] | None:
        return deepcopy(self.users.get(user_id))

    def add_user(self, user: dict[str, str]) -> dict[str, str]:
        self.users[UUID(user["id"])] = deepcopy(user)
        return user

    def add_project(self, project: Project) -> Project:
        return self._put("projects", project)

    def save_project(self, project: Project) -> Project:
        return self._put("projects", project)

    def get_project(self, project_id: UUID) -> Project | None:
        return self.projects.get(project_id)

    def save_organization(self, organization: Organization) -> Organization:
        return self._put("organizations", organization)

    def get_organization(self, organization_id: UUID) -> Organization | None:
        return self.organizations.get(organization_id)

    def get_user_organizations(self, user_id: UUID) -> list[Organization]:
        return [
            organization
            for organization in self.organizations.values()
            if user_id in organization.member_ids
        ]

    def get_organization_projects(self, organization_id: UUID) -> list[Project]:
        return [p for p in self.projects.values() if p.organization_id == organization_id]

    def organization_project_count(self, organization_id: UUID) -> int:
        return sum(project.organization_id == organization_id for project in self.projects.values())

    def save_organization_announcement(self, item: OrganizationAnnouncement):
        return self._put("organization_announcements", item)

    def get_organization_announcement(self, item_id: UUID):
        return self.organization_announcements.get(item_id)

    def get_organization_announcements(self, organization_id: UUID, limit: int = 50):
        return sorted(
            (
                i
                for i in self.organization_announcements.values()
                if i.organization_id == organization_id
            ),
            key=lambda i: i.created_at,
            reverse=True,
        )[:limit]

    def save_organization_event(self, item: OrganizationEvent):
        return self._put("organization_events", item)

    def get_organization_event(self, item_id: UUID):
        return self.organization_events.get(item_id)

    def get_organization_events(self, organization_id: UUID):
        return [
            i for i in self.organization_events.values() if i.organization_id == organization_id
        ]

    def get_member(self, member_id: UUID) -> Member | None:
        return self.members.get(member_id)

    def get_holiday(self, holiday_id: UUID) -> Holiday | None:
        return self.holidays.get(holiday_id)

    def get_project_sprints(self, project_id: UUID) -> list[Sprint]:
        return [sprint for sprint in self.sprints.values() if sprint.project_id == project_id]

    def get_project_sprints_page(
        self, project_id: UUID, offset: int, limit: int
    ) -> tuple[list[Sprint], int]:
        rows = sorted(
            self.get_project_sprints(project_id),
            key=lambda sprint: (sprint.start_date, str(sprint.id)),
            reverse=True,
        )
        return rows[offset : offset + limit], len(rows)

    def get_project_invitations(self, project_id: UUID) -> list[Invitation]:
        return [
            invitation
            for invitation in self.invitations.values()
            if invitation.project_id == project_id
        ]

    def get_project_invitations_page(
        self, project_id: UUID, offset: int, limit: int
    ) -> tuple[list[Invitation], int]:
        rows = sorted(
            self.get_project_invitations(project_id),
            key=lambda invitation: str(invitation.id),
        )
        return rows[offset : offset + limit], len(rows)

    def find_project_by_key(self, owner_id: UUID, key: str) -> Project | None:
        return next(
            (
                project
                for project in self.projects.values()
                if project.owner_id == owner_id and project.key == key
            ),
            None,
        )

    def get_user_projects(self, user_id: UUID) -> list[Project]:
        return [
            project
            for project in self.projects.values()
            if project.owner_id == user_id or user_id in project.member_ids
        ]

    def get_user_projects_page(
        self, user_id: UUID, offset: int, limit: int
    ) -> tuple[list[Project], int]:
        rows = sorted(
            self.get_user_projects(user_id),
            key=lambda project: (project.name, str(project.id)),
        )
        return rows[offset : offset + limit], len(rows)

    def get_project_members(self, project: Project) -> list[Member]:
        return [
            self.members[member_id] for member_id in project.member_ids if member_id in self.members
        ]

    def get_project_members_page(
        self, project: Project, offset: int, limit: int
    ) -> tuple[list[Member], int]:
        ids = project.member_ids[offset : offset + limit]
        return [self.members[item] for item in ids if item in self.members], len(project.member_ids)

    def add_invitation(self, invitation: Invitation) -> Invitation:
        return self._put("invitations", invitation)

    def get_invitation(self, invitation_id: UUID) -> Invitation | None:
        return self.invitations.get(invitation_id)

    def save_invitation(self, invitation: Invitation) -> Invitation:
        return self._put("invitations", invitation)

    def delete_invitation(self, invitation_id: UUID) -> None:
        self.invitations.pop(invitation_id, None)

    def delete_holiday(self, holiday_id: UUID) -> None:
        self.holidays.pop(holiday_id, None)

    def delete_issue(self, issue_id: UUID) -> None:
        with self._issue_lock:
            self.issues.pop(issue_id, None)

    def delete_sprint(self, sprint_id: UUID) -> None:
        self.sprints.pop(sprint_id, None)

    def delete_where(self, collection_name: str, **fields) -> None:
        """Remove every record in a collection whose fields all match."""
        records = getattr(self, collection_name)
        for key, record in list(records.items()):
            if all(getattr(record, name) == value for name, value in fields.items()):
                del records[key]

    def delete_user(self, user_id: UUID) -> None:
        self.users.pop(user_id, None)

    def record(self, project_id: UUID, user: dict | None, message: str, tone: str = "neutral"):
        """Note something that happened, for everyone on the project to see."""
        return self._put(
            "activities",
            Activity(
                project_id=project_id,
                actor_id=UUID(user["id"]) if user else None,
                message=message[:300],
                tone=tone,
            ),
        )

    def get_project_activity(self, project_id: UUID, limit: int = 30) -> list[Activity]:
        found = [item for item in self.activities.values() if item.project_id == project_id]
        return sorted(found, key=lambda item: item.at, reverse=True)[:limit]

    def get_project_activity_page(
        self, project_id: UUID, offset: int, limit: int
    ) -> tuple[list[Activity], int]:
        found = sorted(
            (item for item in self.activities.values() if item.project_id == project_id),
            key=lambda item: (item.at, item.id),
            reverse=True,
        )
        return found[offset : offset + limit], len(found)

    def save_activity(self, activity: Activity) -> Activity:
        return self._put("activities", activity)

    def all_projects(self) -> list[Project]:
        return list(self.projects.values())

    def all_projects_page(self, offset: int, limit: int) -> tuple[list[Project], int]:
        rows = sorted(self.projects.values(), key=lambda project: str(project.id))
        return rows[offset : offset + limit], len(rows)

    def due_outbox_page(self, now: datetime, limit: int) -> list:
        rows = [
            row
            for row in self.outbox_deliveries.values()
            if row.sent_at is None
            and row.failed_at is None
            and row.attempts < 5
            and row.next_attempt <= now
            and (row.lease_until is None or row.lease_until <= now)
        ]
        return sorted(rows, key=lambda row: (row.next_attempt, row.id))[:limit]

    def get_integrations(self, project_id: UUID) -> Integrations:
        return self.integrations.get(project_id) or Integrations(id=project_id)

    def save_integrations(self, integrations: Integrations) -> Integrations:
        return self._put("integrations", integrations)

    def claim(self, key: str) -> bool:
        """True the first time a key is claimed, False every time after."""
        if key in self.sent:
            return False
        self.sent[key] = True
        return True

    def claimed(self, key: str) -> bool:
        return key in self.sent

    def add_goal(self, goal: Goal) -> Goal:
        return self._put("goals", goal)

    def get_goal(self, goal_id: UUID) -> Goal | None:
        return self.goals.get(goal_id)

    def get_member_goals(self, project_id: UUID, member_id: UUID) -> list[Goal]:
        return [
            goal
            for goal in self.goals.values()
            if goal.project_id == project_id and goal.member_id == member_id
        ]

    def delete_goal(self, goal_id: UUID) -> None:
        self.goals.pop(goal_id, None)

    def save_epic(self, epic: Epic) -> Epic:
        return self._put("epics", epic)

    def save_triage(self, item: TriageItem) -> TriageItem:
        return self._put("triage", item)

    def get_triage(self, item_id: UUID) -> TriageItem | None:
        return self.triage.get(item_id)

    def get_project_triage(self, project_id: UUID) -> list[TriageItem]:
        return [item for item in self.triage.values() if item.project_id == project_id]

    def save_timer(self, timer: Timer) -> Timer:
        return self._put("timers", timer)

    def get_timer_settlement(self, run_id: UUID) -> TimerSettlement | None:
        return self.timer_settlements.get(run_id)

    def save_timer_settlement(self, settled: TimerSettlement) -> TimerSettlement:
        return self._put("timer_settlements", settled)

    def find_triage_report(self, project_id: UUID, source: str, external_id: str):
        return next(
            (
                item
                for item in self.get_project_triage(project_id)
                if item.source == source and item.external_id == external_id
            ),
            None,
        )

    def save_one_on_one(self, meeting: OneOnOne) -> OneOnOne:
        return self._put("one_on_ones", meeting)

    def save_session(self, session: Session) -> Session:
        cutoff = datetime.now(UTC) - timedelta(days=ACCESS_TOKEN_DAYS + 1)
        for session_id, existing in list(self.sessions.items()):
            if existing.created_at < cutoff:
                del self.sessions[session_id]
        return self._put("sessions", session)

    def get_user_sessions(self, user_id: UUID) -> list[Session]:
        return [s for s in self.sessions.values() if s.user_id == user_id]

    def get_one_on_one(self, meeting_id: UUID) -> OneOnOne | None:
        return self.one_on_ones.get(meeting_id)

    def get_project_one_on_ones(self, project_id: UUID) -> list[OneOnOne]:
        return [m for m in self.one_on_ones.values() if m.project_id == project_id]

    def delete_one_on_one(self, meeting_id: UUID) -> None:
        self.one_on_ones.pop(meeting_id, None)

    def get_timer(self, user_id: UUID) -> Timer | None:
        return self.timers.get(user_id)

    def get_issue_timers(self, project_id: UUID, issue_ids: list[UUID]) -> list[Timer]:
        wanted = set(issue_ids)
        return [
            timer
            for timer in self.timers.values()
            if timer.project_id == project_id and timer.issue_id in wanted
        ]

    def delete_timer(self, user_id: UUID) -> None:
        self.timers.pop(user_id, None)

    def add_attachment(self, attachment: Attachment) -> Attachment:
        return self._put("attachments", attachment)

    def get_attachment(self, attachment_id: UUID) -> Attachment | None:
        return self.attachments.get(attachment_id)

    def get_project_attachments(self, project_id: UUID) -> list[Attachment]:
        return [item for item in self.attachments.values() if item.project_id == project_id]

    def find_attachment_retry(
        self, project_id: UUID, uploaded_by: UUID, content_type: str, digest: str, data: str
    ):
        return next(
            (
                item
                for item in self.get_project_attachments(project_id)
                if item.uploaded_by == uploaded_by
                and item.content_type == content_type
                and item.data == data
                and (item.digest == digest or not item.digest)
            ),
            None,
        )

    def sum_project_attachment_bytes(self, project_id: UUID) -> int:
        return sum(
            item.size_bytes
            or (len(item.data) // 4 * 3 - (len(item.data) - len(item.data.rstrip("="))))
            for item in self.get_project_attachments(project_id)
        )

    def get_epic(self, epic_id: UUID) -> Epic | None:
        return self.epics.get(epic_id)

    def get_project_epics(self, project_id: UUID) -> list[Epic]:
        return [epic for epic in self.epics.values() if epic.project_id == project_id]

    def delete_epic(self, epic_id: UUID) -> None:
        self.epics.pop(epic_id, None)

    def add_comment(self, comment: Comment) -> Comment:
        return self._put("comments", comment)

    def get_comment(self, comment_id: UUID) -> Comment | None:
        return self.comments.get(comment_id)

    def get_issue_comments(self, issue_id: UUID) -> list[Comment]:
        found = [comment for comment in self.comments.values() if comment.issue_id == issue_id]
        return sorted(found, key=lambda comment: (comment.created_at, comment.id))

    def get_issue_comments_page(
        self, issue_id: UUID, offset: int, limit: int
    ) -> tuple[list[Comment], int]:
        found = self.get_issue_comments(issue_id)
        return found[offset : offset + limit], len(found)

    def get_issue_comments_after_page(
        self, issue_id: UUID, after_created_at: str, after_id: UUID, limit: int
    ) -> tuple[list[Comment], int, bool]:
        found = self.get_issue_comments(issue_id)
        total = len(found)
        cursor_at = datetime.fromisoformat(after_created_at.replace("Z", "+00:00"))
        following = [
            comment for comment in found if (comment.created_at, comment.id) > (cursor_at, after_id)
        ]
        page = following[:limit]
        return page, total, len(following) > len(page)

    def get_project_comments(self, project_id: UUID) -> list[Comment]:
        return [comment for comment in self.comments.values() if comment.project_id == project_id]

    def get_comments_on(self, issue_ids: list[UUID]) -> list[Comment]:
        wanted = set(issue_ids)
        return [comment for comment in self.comments.values() if comment.issue_id in wanted]

    def delete_comment(self, comment_id: UUID) -> None:
        self.comments.pop(comment_id, None)

    def add_notifications(self, notes: list[Notification]) -> None:
        for note in notes:
            self._put("notifications", note)

    def get_notifications(self, user_id: UUID, limit: int = 50) -> tuple[int, list[Notification]]:
        """How many are unread, and the newest `limit` of them."""
        mine = [note for note in self.notifications.values() if note.user_id == user_id]
        mine.sort(key=lambda note: note.created_at, reverse=True)
        return sum(not note.read for note in mine), mine[:limit]

    def mark_read(self, user_id: UUID, ids: list[UUID] | None) -> None:
        for note in self.notifications.values():
            if note.user_id == user_id and (ids is None or note.id in ids):
                note.read = True

    def save_review(self, saved: SavedReview) -> SavedReview:
        return self._put("saved_reviews", saved)

    def get_saved_reviews(self, project_id: UUID, member_id: UUID) -> list[SavedReview]:
        return [
            saved
            for saved in self.saved_reviews.values()
            if saved.project_id == project_id and saved.member_id == member_id
        ]

    def add_memories(self, memories: list[Memory]) -> list[Memory]:
        return [self._put("memories", memory) for memory in memories]

    def get_memory(self, memory_id: UUID) -> Memory | None:
        return self.memories.get(memory_id)

    def get_project_memories(self, project_id: UUID) -> list[Memory]:
        return [memory for memory in self.memories.values() if memory.project_id == project_id]

    def delete_memory(self, memory_id: UUID) -> None:
        self.memories.pop(memory_id, None)

    def add_work_entries(self, entries: list[WorkEntry]) -> list[WorkEntry]:
        return [self._put("work_entries", entry) for entry in entries]

    def get_work_entry(self, entry_id: UUID) -> WorkEntry | None:
        return self.work_entries.get(entry_id)

    def get_member_work_entries(
        self, project_id: UUID, member_id: UUID, start: date, end: date
    ) -> list[WorkEntry]:
        return [
            entry
            for entry in self.work_entries.values()
            if entry.project_id == project_id
            and entry.member_id == member_id
            and start <= entry.day <= end
        ]

    def get_project_work_entries(self, project_id: UUID, start: date, end: date) -> list[WorkEntry]:
        return [
            entry
            for entry in self.work_entries.values()
            if entry.project_id == project_id and start <= entry.day <= end
        ]

    def delete_work_entry(self, entry_id: UUID) -> None:
        self.work_entries.pop(entry_id, None)


class MongoStore(MemoryStore):
    """Reads and writes MongoDB directly.

    It used to load every document into RAM at startup and inherit MemoryStore's
    scans, so a read cost time proportional to *all* data rather than to the
    project asked about, and one large tenant slowed down everyone else. Reads
    are queries now, against the indexes created below, and nothing is mirrored.
    """

    collections = {
        **WORKSPACE_COLLECTIONS,
        "members": Member,
        "sprints": Sprint,
        "holidays": Holiday,
        "leave_requests": LeaveRequest,
        "recognitions": Recognition,
        "work_logs": WorkLog,
        "issues": Issue,
        "projects": Project,
        "organizations": Organization,
        "organization_announcements": OrganizationAnnouncement,
        "organization_events": OrganizationEvent,
        "invitations": Invitation,
        "memories": Memory,
        "work_entries": WorkEntry,
        "activities": Activity,
        "goals": Goal,
        "saved_reviews": SavedReview,
        "integrations": Integrations,
        "comments": Comment,
        "notifications": Notification,
        "epics": Epic,
        "attachments": Attachment,
        "timers": Timer,
        "timer_settlements": TimerSettlement,
        "triage": TriageItem,
        "one_on_ones": OneOnOne,
        "sessions": Session,
        "operations": MutationReceipt,
    }

    # The field each query filters on. Anything read by a non-id field needs one
    # of these, or Mongo falls back to a collection scan and we are back where
    # we started.
    indexes = {
        **{
            name: ["user_id"]
            for name in WORKSPACE_COLLECTIONS
            if name not in {"audit_events", "ai_usage"}
        },
        "ai_usage": ["scope_id", "day"],
        "audit_events": ["organization_id", "at"],
        "organizations": ["member_ids", "admin_ids"],
        "organization_announcements": ["organization_id", "created_at"],
        "organization_events": ["organization_id", "starts_at", "invited_ids"],
        "sprints": ["project_id"],
        "issues": ["sprint_id", "assignee_id", "project_id"],
        "work_logs": ["sprint_id", "member_id"],
        "holidays": ["member_id", "project_id"],
        "invitations": ["project_id", "email"],
        "projects": ["owner_id", "member_ids"],
        "memories": ["project_id"],
        "work_entries": ["member_id", "project_id", "day"],
        "activities": ["project_id", "at"],
        "goals": ["project_id", "member_id"],
        "saved_reviews": ["project_id", "member_id"],
        "comments": ["issue_id", "project_id"],
        "notifications": ["user_id", "created_at"],
        "epics": ["project_id"],
        "attachments": ["project_id"],
        "triage": ["project_id"],
        "one_on_ones": ["project_id"],
        "sessions": ["user_id", "created_at"],
        "timers": ["project_id", "issue_id"],
        "timer_settlements": ["project_id", "actor_id"],
        "operations": ["project_id", "actor_id"],
        "outbox_deliveries": ["sent_at", "failed_at", "next_attempt", "lease_until"],
    }

    # Constraints the data depends on, not just lookups. Declared apart from the
    # plain indexes above because creating both on one field conflicts.
    unique_indexes = {
        "users": ["email", "id"],
    }

    audited_collections = (
        set(WORKSPACE_COLLECTIONS)
        | {
            "users",
            "members",
            "timers",
            "projects",
            "organizations",
            "sprints",
            "issues",
            "epics",
            "comments",
            "attachments",
            "holidays",
            "work_logs",
            "integrations",
            "invitations",
            "organization_announcements",
            "organization_events",
            "triage",
            "work_entries",
            "leave_requests",
            "recognitions",
            "goals",
            "saved_reviews",
            "one_on_ones",
            "notifications",
            "sessions",
        }
    ) - {
        "sent",
        "counters",
        "operations",
        "organization_operations",
        "business_operations",
        "company_operations",
        "timer_settlements",
        "activities",
        "audit_events",
    }
    shared_audit_collections = {
        "organizations",
        "projects",
        "sprints",
        "issues",
        "epics",
        "comments",
        "attachments",
        "holidays",
        "work_logs",
        "integrations",
        "invitations",
        "organization_announcements",
        "organization_events",
        "triage",
        "company_policies",
        "company_delegations",
        "company_employees",
        "company_invitations",
        "time_sheets",
        "expense_claims",
        "expense_receipts",
        "business_decisions",
        "organization_time_off",
    }
    audited_fields = {
        "name",
        "email",
        "title",
        "skills",
        "avatar",
        "password_hash",
        "token_version",
        "email_verified",
        "totp_secret",
        "email_notifications",
        "digest",
        "member_ids",
        "lead_ids",
        "manager_ids",
        "admin_ids",
        "owner_id",
        "reporting_lines",
        "access_policy",
        "status",
        "column",
        "assignee_id",
        "member_id",
        "sprint_id",
        "points",
        "hours",
        "version",
        "feedback_version",
        "published_at",
        "starts_at",
        "ends_at",
        "start",
        "end",
        "day",
        "closed_at",
        "cancelled_at",
        "responses",
        "invited_ids",
        "timezone",
        "workday_start",
        "quiet_start",
        "quiet_end",
        "reminders",
        "theme",
        "synced_at",
        "window_end",
        "read",
        "sent_at",
        "attempts",
        "shared",
        "capacity_hours_per_day",
        "finance_ids",
        "department",
        "location",
        "start_date",
        "leave_allowance",
        "completed_tasks",
        "offboarding_tasks",
        "cost_centre",
        "receipt_exception",
        "policy_snapshot",
        "expense_enabled",
        "expense_limits",
        "cost_centres",
        "leave_enabled",
        "annual_leave_days",
        "leave_accrual",
        "receipt_quota_mb",
        "retain_financial_on_deletion",
        "delegate_id",
        "kinds",
        "entries",
        "week",
        "amount",
        "currency",
        "category",
        "reviewer_id",
        "review_comment",
        "payment_reference",
        "paid_at",
        "receipt_id",
        "revision",
        "updated_at",
        "end_date",
        "half_day",
    }

    def __init__(self) -> None:
        super().__init__()
        self.client = MongoClient(
            settings.mongodb_url,
            serverSelectionTimeoutMS=settings.mongodb_server_selection_timeout_ms,
        )
        self.database = self.client[settings.mongodb_database]
        self.client.admin.command("ping")
        self._ensure_indexes()

    def _ensure_indexes(self) -> None:
        for collection_name, fields in self.indexes.items():
            self.database[collection_name].create_indexes(
                [IndexModel([(field, 1)]) for field in fields]
            )
        for collection_name, fields in self.unique_indexes.items():
            self.database[collection_name].create_indexes(
                [IndexModel([(field, 1)], unique=True) for field in fields]
            )
        # One project key per owner, enforced by the database rather than only
        # by the check in the router, which two concurrent requests can both pass.
        self.database["projects"].create_index([("owner_id", 1), ("key", 1)], unique=True)
        self.database["attachments"].create_index(
            [("project_id", 1), ("uploaded_by", 1), ("content_type", 1), ("digest", 1)]
        )
        # New metadata-only quota sums can be satisfied from this index without
        # reading the base64 field. Legacy rows still use the conservative fallback.
        self.database["attachments"].create_index([("project_id", 1), ("size_bytes", 1)])
        self.database["expense_receipts"].create_index([("organization_id", 1), ("size_bytes", 1)])
        self.database["outbox_deliveries"].create_index(
            [
                ("sent_at", 1),
                ("failed_at", 1),
                ("next_attempt", 1),
                ("lease_until", 1),
                ("id", 1),
            ]
        )
        self.database["projects"].create_index([("id", 1)])
        self.database["projects"].create_index([("member_ids", 1), ("name", 1), ("id", 1)])
        self.database["projects"].create_index([("owner_id", 1), ("name", 1), ("id", 1)])
        self.database["sprints"].create_index([("project_id", 1), ("start_date", -1), ("id", -1)])
        self.database["invitations"].create_index([("project_id", 1), ("id", 1)])
        self.database["comments"].create_index([("issue_id", 1), ("created_at", 1), ("id", 1)])
        self.database["issues"].create_index(
            [
                ("project_id", 1),
                ("sprint_id", 1),
                ("split_into", 1),
                ("rank", 1),
                ("number", 1),
                ("id", 1),
            ]
        )
        self.database["issues"].create_index(
            [
                ("project_id", 1),
                ("split_into", 1),
                ("assignee_id", 1),
                ("completed_on", 1),
                ("number", 1),
            ]
        )
        self.database["audit_log"].create_indexes(
            [
                IndexModel([("actor_id", 1), ("at", -1), ("id", -1)]),
                IndexModel([("subject_id", 1), ("at", -1), ("id", -1)]),
                IndexModel([("organization_id", 1), ("at", -1), ("id", -1)]),
            ]
        )
        self.database["activities"].create_index([("project_id", 1), ("at", -1), ("id", -1)])
        self.database["work_logs"].create_index([("sprint_id", 1), ("logged_at", -1), ("id", -1)])
        self.database["recognitions"].create_indexes(
            [
                IndexModel([("project_id", 1), ("shared", 1), ("created_at", -1), ("id", -1)]),
                IndexModel([("project_id", 1), ("member_id", 1), ("created_at", -1), ("id", -1)]),
                IndexModel([("project_id", 1), ("author_id", 1), ("created_at", -1), ("id", -1)]),
            ]
        )
        self.database["leave_requests"].create_index(
            [("project_id", 1), ("member_id", 1), ("created_at", -1), ("id", -1)]
        )
        self.database["triage"].create_index([("project_id", 1), ("source", 1), ("external_id", 1)])
        # Everything claimed is only asked about for a few days: a standup or a
        # reminder on its own date, a signed-out session until its token would
        # have expired anyway. Past that, Mongo drops it rather than keeping one
        # row per sign-out forever.
        self.database["sent"].create_index(
            "at", expireAfterSeconds=(ACCESS_TOKEN_DAYS + 1) * 24 * 3600
        )

    # -- reading ---------------------------------------------------------

    def _session_options(self):
        transaction = _mongo_transaction.get()
        return (
            {"session": transaction[1]}
            if transaction and transaction[0] is self and transaction[1] is not None
            else {}
        )

    def _transactional_write(self, callback):
        # Mongomock is used only for repository shape tests and does not model
        # sessions. Real deployments and integration tests still require the
        # replica-set transactions established by MongoStore.atomic().
        if self.client.__class__.__module__.startswith("mongomock"):
            token = _mongo_transaction.set((self, None))
            try:
                return callback()
            finally:
                _mongo_transaction.reset(token)
        return self.atomic(callback)

    def atomic(self, callback):
        active = _mongo_transaction.get()
        if active and active[0] is self:
            return callback()

        def attempt(session):
            token = _mongo_transaction.set((self, session))
            try:
                return callback()
            finally:
                _mongo_transaction.reset(token)

        try:
            with timeout(20), self.client.start_session() as session:
                return session.with_transaction(
                    attempt,
                    read_concern=ReadConcern("snapshot"),
                    write_concern=WriteConcern("majority"),
                    max_commit_time_ms=10_000,
                )
        except OperationFailure as error:
            if error.code in (20, 303):
                raise HTTPException(
                    status_code=503,
                    detail=(
                        "This workspace needs MongoDB transaction support for this change. "
                        "Use a replica set or Atlas. This transaction saved no changes."
                    ),
                ) from error
            raise

    def _one(self, collection_name: str, model, **query):
        document = self.database[collection_name].find_one(query, **self._session_options())
        return (
            model.model_validate({key: value for key, value in document.items() if key != "_id"})
            if document
            else None
        )

    def workspace_records(self, collection: str, **query):
        return self._many(
            collection,
            WORKSPACE_COLLECTIONS[collection],
            **{
                key: str(value)
                if isinstance(value, UUID)
                else value.isoformat()
                if isinstance(value, (date, datetime))
                else value
                for key, value in query.items()
            },
        )

    def workspace_records_page(self, collection: str, offset: int, limit: int, **query):
        normalized = {
            key: str(value)
            if isinstance(value, UUID)
            else value.isoformat()
            if isinstance(value, (date, datetime))
            else value
            for key, value in query.items()
        }
        collection_obj = self.database[collection]
        total = collection_obj.count_documents(normalized, **self._session_options())
        rows = (
            collection_obj.find(normalized, **self._session_options())
            .sort("id", 1)
            .skip(offset)
            .limit(limit)
        )
        model = WORKSPACE_COLLECTIONS[collection]
        return (
            [
                model.model_validate({key: value for key, value in row.items() if key != "_id"})
                for row in rows
            ],
            total,
        )

    def collection_page(
        self,
        collection: str,
        offset: int,
        limit: int,
        *,
        order: tuple[tuple[str, int], ...] = (("id", 1),),
        **query,
    ):
        if collection not in self.collections:
            raise ValueError("Unknown Arc collection")
        normalized = {
            key: str(value)
            if isinstance(value, UUID)
            else {
                operator: operand.isoformat() if isinstance(operand, (date, datetime)) else operand
                for operator, operand in value.items()
            }
            if isinstance(value, dict)
            else value.isoformat()
            if isinstance(value, (date, datetime))
            else value
            for key, value in query.items()
        }
        collection_obj = self.database[collection]
        total = collection_obj.count_documents(normalized, **self._session_options())
        rows = (
            collection_obj.find(normalized, **self._session_options())
            .sort(list(order))
            .skip(offset)
            .limit(limit)
        )
        model = self.collections[collection]
        return (
            [
                model.model_validate({key: value for key, value in row.items() if key != "_id"})
                for row in rows
            ],
            total,
        )

    def sum_workspace_payload_bytes(self, collection: str, *, exclude_id=None, **query) -> int:
        match = {
            key: str(value) if isinstance(value, UUID) else value for key, value in query.items()
        }
        if exclude_id is not None:
            match["id"] = {"$ne": str(exclude_id)}
        size_expression = {
            "$cond": [
                {"$gt": [{"$ifNull": ["$size_bytes", 0]}, 0]},
                "$size_bytes",
                {"$multiply": [{"$strLenBytes": {"$ifNull": ["$data", ""]}}, 0.75]},
            ]
        }
        pipeline = [
            {"$match": match},
            {"$group": {"_id": None, "total": {"$sum": size_expression}}},
        ]
        result = next(
            iter(self.database[collection].aggregate(pipeline, **self._session_options())), None
        )
        # Legacy base64 lengths can estimate the decoded length with at most
        # two bytes of overcount; round up to keep quota enforcement safe.
        return int(result["total"] + 0.999999) if result else 0

    def _many(self, collection_name: str, model, **query) -> list:
        found = self.database[collection_name].find(query, **self._session_options())
        return [
            model.model_validate({key: value for key, value in document.items() if key != "_id"})
            for document in found
        ]

    def recent_audit_events(self, organization_id: UUID, limit=100):
        rows = (
            self.database["audit_events"]
            .find({"organization_id": str(organization_id)}, **self._session_options())
            .sort("at", -1)
            .limit(limit)
        )
        model = WORKSPACE_COLLECTIONS["audit_events"]
        return [
            model.model_validate({key: value for key, value in row.items() if key != "_id"})
            for row in rows
        ]

    def get_issue(self, issue_id: UUID) -> Issue | None:
        return self._one("issues", Issue, id=str(issue_id))

    def get_mutation(self, operation_id: UUID) -> MutationReceipt | None:
        return self._one("operations", MutationReceipt, id=str(operation_id))

    def get_sprint(self, sprint_id: UUID) -> Sprint | None:
        return self._one("sprints", Sprint, id=str(sprint_id))

    def get_project(self, project_id: UUID) -> Project | None:
        return self._one("projects", Project, id=str(project_id))

    def get_organization(self, organization_id: UUID) -> Organization | None:
        return self._one("organizations", Organization, id=str(organization_id))

    def get_user_organizations(self, user_id: UUID) -> list[Organization]:
        return self._many("organizations", Organization, member_ids=str(user_id))

    def get_organization_projects(self, organization_id: UUID) -> list[Project]:
        return self._many("projects", Project, organization_id=str(organization_id))

    def organization_project_count(self, organization_id: UUID) -> int:
        return self.database["projects"].count_documents({"organization_id": str(organization_id)})

    def get_organization_announcement(self, item_id: UUID):
        return self._one("organization_announcements", OrganizationAnnouncement, id=str(item_id))

    def get_organization_announcements(self, organization_id: UUID, limit: int = 50):
        rows = (
            self.database["organization_announcements"]
            .find({"organization_id": str(organization_id)})
            .sort("created_at", -1)
            .limit(limit)
        )
        return [
            OrganizationAnnouncement.model_validate(
                {key: value for key, value in row.items() if key != "_id"}
            )
            for row in rows
        ]

    def get_organization_event(self, item_id: UUID):
        return self._one("organization_events", OrganizationEvent, id=str(item_id))

    def get_organization_events(self, organization_id: UUID):
        return self._many(
            "organization_events", OrganizationEvent, organization_id=str(organization_id)
        )

    def get_member(self, member_id: UUID) -> Member | None:
        return self._one("members", Member, id=str(member_id))

    def get_holiday(self, holiday_id: UUID) -> Holiday | None:
        return self._one("holidays", Holiday, id=str(holiday_id))

    def get_leave_request(self, request_id: UUID) -> LeaveRequest | None:
        return self._one("leave_requests", LeaveRequest, id=str(request_id))

    def get_project_leave_requests(self, project_id: UUID) -> list[LeaveRequest]:
        return self._many("leave_requests", LeaveRequest, project_id=str(project_id))

    def get_project_leave_requests_page(
        self, project_id: UUID, visible_member_ids: set[UUID], offset: int, limit: int
    ) -> tuple[list[LeaveRequest], int]:
        query = {
            "project_id": str(project_id),
            "member_id": {"$in": [str(member_id) for member_id in visible_member_ids]},
        }
        collection = self.database["leave_requests"]
        total = collection.count_documents(query, **self._session_options())
        rows = (
            collection.find(query, **self._session_options())
            .sort([("created_at", 1), ("id", 1)])
            .skip(offset)
            .limit(limit)
        )
        return (
            [
                LeaveRequest.model_validate(
                    {key: value for key, value in row.items() if key != "_id"}
                )
                for row in rows
            ],
            total,
        )

    def get_recognition(self, recognition_id: UUID) -> Recognition | None:
        return self._one("recognitions", Recognition, id=str(recognition_id))

    def get_project_recognitions(self, project_id: UUID) -> list[Recognition]:
        return self._many("recognitions", Recognition, project_id=str(project_id))

    def get_project_recognitions_page(
        self, project_id: UUID, actor_id: UUID, offset: int, limit: int
    ) -> tuple[list[Recognition], int]:
        query = {
            "project_id": str(project_id),
            "$or": [
                {"shared": True},
                {"member_id": str(actor_id)},
                {"author_id": str(actor_id)},
            ],
        }
        collection = self.database["recognitions"]
        total = collection.count_documents(query, **self._session_options())
        rows = (
            collection.find(query, **self._session_options())
            # Newest first, as the in-memory store and the page show them.
            .sort([("created_at", -1), ("id", -1)])
            .skip(offset)
            .limit(limit)
        )
        return (
            [
                Recognition.model_validate(
                    {key: value for key, value in row.items() if key != "_id"}
                )
                for row in rows
            ],
            total,
        )

    def get_invitation(self, invitation_id: UUID) -> Invitation | None:
        return self._one("invitations", Invitation, id=str(invitation_id))

    def get_sprint_issues(self, sprint_id: UUID) -> list[Issue]:
        return [
            issue
            for issue in self._many("issues", Issue, sprint_id=str(sprint_id))
            if not issue.split_into
        ]

    def get_memory(self, memory_id: UUID) -> Memory | None:
        return self._one("memories", Memory, id=str(memory_id))

    def get_project_memories(self, project_id: UUID) -> list[Memory]:
        return self._many("memories", Memory, project_id=str(project_id))

    def get_work_entry(self, entry_id: UUID) -> WorkEntry | None:
        return self._one("work_entries", WorkEntry, id=str(entry_id))

    def get_goal(self, goal_id: UUID) -> Goal | None:
        return self._one("goals", Goal, id=str(goal_id))

    def get_comment(self, comment_id: UUID) -> Comment | None:
        return self._one("comments", Comment, id=str(comment_id))

    def get_issue_comments(self, issue_id: UUID) -> list[Comment]:
        found = self._many("comments", Comment, issue_id=str(issue_id))
        return sorted(found, key=lambda comment: (comment.created_at, comment.id))

    def get_issue_comments_page(
        self, issue_id: UUID, offset: int, limit: int
    ) -> tuple[list[Comment], int]:
        query = {"issue_id": str(issue_id)}
        collection = self.database["comments"]
        total = collection.count_documents(query)
        rows = (
            collection.find(query, **self._session_options())
            .sort([("created_at", -1), ("id", -1)])
            .skip(offset)
            .limit(limit)
        )
        page = [
            Comment.model_validate({key: value for key, value in row.items() if key != "_id"})
            for row in rows
        ]
        return (
            page,
            total,
        )

    def get_issue_comments_after_page(
        self, issue_id: UUID, after_created_at: str, after_id: UUID, limit: int
    ) -> tuple[list[Comment], int, bool]:
        base = {"issue_id": str(issue_id)}
        collection = self.database["comments"]
        total = collection.count_documents(base)
        query = {
            **base,
            "$or": [
                {"created_at": {"$gt": after_created_at}},
                {"created_at": after_created_at, "id": {"$gt": str(after_id)}},
            ],
        }
        rows = list(
            collection.find(query, **self._session_options())
            .sort([("created_at", 1), ("id", 1)])
            .limit(limit + 1)
        )
        has_more = len(rows) > limit
        page = rows[:limit]
        return (
            [
                Comment.model_validate({key: value for key, value in row.items() if key != "_id"})
                for row in page
            ],
            total,
            has_more,
        )

    def get_project_comments(self, project_id: UUID) -> list[Comment]:
        return self._many("comments", Comment, project_id=str(project_id))

    def get_comments_on(self, issue_ids: list[UUID]) -> list[Comment]:
        wanted = [str(issue_id) for issue_id in issue_ids]
        return self._many("comments", Comment, issue_id={"$in": wanted})

    def all_projects(self) -> list[Project]:
        return self._many("projects", Project)

    def all_projects_page(self, offset: int, limit: int) -> tuple[list[Project], int]:
        collection = self.database["projects"]
        total = collection.count_documents({})
        rows = collection.find({}).sort("id", 1).skip(offset).limit(limit)
        return (
            [
                Project.model_validate({key: value for key, value in row.items() if key != "_id"})
                for row in rows
            ],
            total,
        )

    def due_outbox_page(self, now: datetime, limit: int) -> list:
        from .workspace_models import OutboxDelivery

        query = {
            "sent_at": None,
            "failed_at": None,
            "attempts": {"$lt": 5},
            "next_attempt": {"$lte": now.isoformat()},
            "$or": [{"lease_until": None}, {"lease_until": {"$lte": now.isoformat()}}],
        }
        rows = (
            self.database["outbox_deliveries"]
            .find(query, **self._session_options())
            .sort([("next_attempt", 1), ("id", 1)])
            .limit(limit)
        )
        return [
            OutboxDelivery.model_validate(
                {key: value for key, value in row.items() if key != "_id"}
            )
            for row in rows
        ]

    def get_integrations(self, project_id: UUID) -> Integrations:
        return self._one("integrations", Integrations, id=str(project_id)) or Integrations(
            id=project_id
        )

    def claim(self, key: str) -> bool:
        # The unique _id is what makes this safe across workers: two processes
        # claiming the same standup cannot both succeed.
        try:
            self.database["sent"].insert_one({"_id": key, "at": datetime.now(UTC)})
        except DuplicateKeyError:
            return False
        return True

    def claimed(self, key: str) -> bool:
        return self.database["sent"].find_one({"_id": key}) is not None

    def get_epic(self, epic_id: UUID) -> Epic | None:
        return self._one("epics", Epic, id=str(epic_id))

    def get_attachment(self, attachment_id: UUID) -> Attachment | None:
        return self._one("attachments", Attachment, id=str(attachment_id))

    def get_project_attachments(self, project_id: UUID) -> list[Attachment]:
        return self._many("attachments", Attachment, project_id=str(project_id))

    def find_attachment_retry(
        self, project_id: UUID, uploaded_by: UUID, content_type: str, digest: str, data: str
    ):
        found = self._one(
            "attachments",
            Attachment,
            project_id=str(project_id),
            uploaded_by=str(uploaded_by),
            content_type=content_type,
            digest=digest,
            data=data,
        )
        if found:
            return found
        # Legacy records have no digest. Exact equality is evaluated by Mongo;
        # only the single matching document, if any, crosses the DB boundary.
        return self._one(
            "attachments",
            Attachment,
            project_id=str(project_id),
            uploaded_by=str(uploaded_by),
            content_type=content_type,
            data=data,
        )

    def sum_project_attachment_bytes(self, project_id: UUID) -> int:
        return self.sum_workspace_payload_bytes("attachments", project_id=project_id)

    def get_timer(self, user_id: UUID) -> Timer | None:
        return self._one("timers", Timer, id=str(user_id))

    def get_timer_settlement(self, run_id: UUID) -> TimerSettlement | None:
        return self._one("timer_settlements", TimerSettlement, id=str(run_id))

    def find_triage_report(self, project_id: UUID, source: str, external_id: str):
        return self._one(
            "triage", TriageItem, project_id=str(project_id), source=source, external_id=external_id
        )

    def get_issue_timers(self, project_id: UUID, issue_ids: list[UUID]) -> list[Timer]:
        return self._many(
            "timers",
            Timer,
            project_id=str(project_id),
            issue_id={"$in": [str(issue_id) for issue_id in issue_ids]},
        )

    def get_one_on_one(self, meeting_id: UUID) -> OneOnOne | None:
        return self._one("one_on_ones", OneOnOne, id=str(meeting_id))

    def get_project_one_on_ones(self, project_id: UUID) -> list[OneOnOne]:
        return self._many("one_on_ones", OneOnOne, project_id=str(project_id))

    def get_user_sessions(self, user_id: UUID) -> list[Session]:
        return self._many("sessions", Session, user_id=str(user_id))

    def save_session(self, session: Session) -> Session:
        transaction = _mongo_transaction.get()
        if not transaction or transaction[0] is not self:
            return self._transactional_write(lambda: self.save_session(session))
        cutoff = datetime.now(UTC) - timedelta(days=ACCESS_TOKEN_DAYS + 1)
        self.delete_where("sessions", created_at={"$lt": cutoff.isoformat()})
        return self._put("sessions", session)

    def delete_one_on_one(self, meeting_id: UUID) -> None:
        self._delete("one_on_ones", meeting_id)

    def get_triage(self, item_id: UUID) -> TriageItem | None:
        return self._one("triage", TriageItem, id=str(item_id))

    def get_project_triage(self, project_id: UUID) -> list[TriageItem]:
        return self._many("triage", TriageItem, project_id=str(project_id))

    def delete_timer(self, user_id: UUID) -> None:
        self._delete("timers", user_id)

    def get_project_epics(self, project_id: UUID) -> list[Epic]:
        return self._many("epics", Epic, project_id=str(project_id))

    def get_member_goals(self, project_id: UUID, member_id: UUID) -> list[Goal]:
        return self._many("goals", Goal, project_id=str(project_id), member_id=str(member_id))

    def get_saved_reviews(self, project_id: UUID, member_id: UUID) -> list[SavedReview]:
        return self._many(
            "saved_reviews", SavedReview, project_id=str(project_id), member_id=str(member_id)
        )

    def get_project_activity(self, project_id: UUID, limit: int = 30) -> list[Activity]:
        # ISO timestamps sort as the moments do, so the newest are read first.
        found = (
            self.database["activities"]
            .find({"project_id": str(project_id)})
            .sort("at", -1)
            .limit(limit)
        )
        return [Activity.model_validate(document) for document in found]

    def get_project_activity_page(
        self, project_id: UUID, offset: int, limit: int
    ) -> tuple[list[Activity], int]:
        collection = self.database["activities"]
        query = {"project_id": str(project_id)}
        total = collection.count_documents(query)
        rows = (
            collection.find(query, **self._session_options())
            .sort([("at", -1), ("id", -1)])
            .skip(offset)
            .limit(limit)
        )
        return [Activity.model_validate(document) for document in rows], total

    def get_project_work_entries(self, project_id: UUID, start: date, end: date) -> list[WorkEntry]:
        return self._many(
            "work_entries",
            WorkEntry,
            project_id=str(project_id),
            day={"$gte": start.isoformat(), "$lte": end.isoformat()},
        )

    def get_member_work_entries(
        self, project_id: UUID, member_id: UUID, start: date, end: date
    ) -> list[WorkEntry]:
        # Days are stored as ISO strings, which sort the way the dates do.
        return self._many(
            "work_entries",
            WorkEntry,
            project_id=str(project_id),
            member_id=str(member_id),
            day={"$gte": start.isoformat(), "$lte": end.isoformat()},
        )

    def get_sprint_work_logs(self, sprint: Sprint) -> list[WorkLog]:
        return self._many("work_logs", WorkLog, sprint_id=str(sprint.id))

    def get_project_sprints(self, project_id: UUID) -> list[Sprint]:
        return self._many("sprints", Sprint, project_id=str(project_id))

    def get_project_sprints_page(
        self, project_id: UUID, offset: int, limit: int
    ) -> tuple[list[Sprint], int]:
        collection = self.database["sprints"]
        query = {"project_id": str(project_id)}
        total = collection.count_documents(query)
        rows = (
            collection.find(query).sort([("start_date", -1), ("id", -1)]).skip(offset).limit(limit)
        )
        return (
            [
                Sprint.model_validate({key: value for key, value in row.items() if key != "_id"})
                for row in rows
            ],
            total,
        )

    def get_project_invitations(self, project_id: UUID) -> list[Invitation]:
        return self._many("invitations", Invitation, project_id=str(project_id))

    def get_project_invitations_page(
        self, project_id: UUID, offset: int, limit: int
    ) -> tuple[list[Invitation], int]:
        collection = self.database["invitations"]
        query = {"project_id": str(project_id)}
        total = collection.count_documents(query)
        rows = collection.find(query).sort("id", 1).skip(offset).limit(limit)
        return (
            [
                Invitation.model_validate(
                    {key: value for key, value in row.items() if key != "_id"}
                )
                for row in rows
            ],
            total,
        )

    def _sprint_ids(self, project: Project) -> list[str]:
        return [
            document["id"]
            for document in self.database["sprints"].find(
                {"project_id": str(project.id)},
                {"id": 1},
                **self._session_options(),
            )
        ]

    def get_project_issues(self, project: Project) -> list[Issue]:
        return [
            issue
            for issue in self._many("issues", Issue, project_id=str(project.id))
            if not issue.split_into
        ]

    def project_issue_count(self, project_id: UUID) -> int:
        return self.database["issues"].count_documents({"project_id": str(project_id)})

    def get_project_issues_page(
        self,
        project_id: UUID,
        project_key: str,
        offset: int,
        limit: int,
        *,
        assignee_id: UUID | None = None,
        completed_since: date | None = None,
        query_text: str | None = None,
    ) -> tuple[list[Issue], int]:
        query = {"project_id": str(project_id), "split_into": []}
        if assignee_id is not None:
            query["assignee_id"] = str(assignee_id)
        if completed_since is not None:
            query["completed_on"] = {"$gte": completed_since.isoformat()}
        pipeline = [{"$match": query}]
        if query_text and query_text.strip():
            needle = query_text.strip().lower()
            escaped = re.escape(needle)
            number = None
            prefix = f"{project_key.lower()}-"
            number_text = needle[len(prefix) :] if needle.startswith(prefix) else needle
            if number_text.isdigit():
                number = int(number_text)
            matches = [
                {"title": {"$regex": escaped, "$options": "i"}},
                {"description": {"$regex": escaped, "$options": "i"}},
            ]
            if number is not None:
                matches.append({"number": number})
            query["$or"] = matches
            title_match = {
                "$regexMatch": {
                    "input": {"$toLower": {"$ifNull": ["$title", ""]}},
                    "regex": escaped,
                }
            }
            if number is not None:
                rank = {
                    "$cond": [
                        {"$eq": ["$number", number]},
                        0,
                        {"$cond": [title_match, 1, 2]},
                    ]
                }
            else:
                rank = {"$cond": [title_match, 1, 2]}
            pipeline = [
                {"$match": query},
                {"$set": {"_arc_search_rank": rank}},
                {"$sort": {"_arc_search_rank": 1, "number": -1, "id": 1}},
                {"$skip": offset},
                {"$limit": limit},
            ]
        else:
            pipeline.extend(
                [
                    {"$sort": {"number": 1, "id": 1}},
                    {"$skip": offset},
                    {"$limit": limit},
                ]
            )
        collection = self.database["issues"]
        total = collection.count_documents(query, **self._session_options())
        rows = collection.aggregate(pipeline, **self._session_options())
        return (
            [
                Issue.model_validate({key: value for key, value in row.items() if key != "_id"})
                for row in rows
            ],
            total,
        )

    def get_project_issues_by_id(self, project_id: UUID) -> list[Issue]:
        return self._many("issues", Issue, project_id=str(project_id))

    def next_issue_number(self, project_id: UUID) -> int:
        # One atomic increment, so two requests cannot read the same number.
        counter = self.database["counters"].find_one_and_update(
            {"_id": str(project_id)},
            {"$inc": {"issues": 1}},
            upsert=True,
            return_document=ReturnDocument.AFTER,
            **self._session_options(),
        )
        number = counter["issues"]
        if number == 1:
            # First use in a project that already has stories: start above them.
            highest = self._highest_issue_number(project_id)
            if highest:
                self.database["counters"].update_one(
                    {"_id": str(project_id)},
                    {"$set": {"issues": highest + 1}},
                    **self._session_options(),
                )
                return highest + 1
        return number

    def delete_project_counter(self, project_id: UUID) -> None:
        self.database["counters"].delete_one({"_id": str(project_id)}, **self._session_options())

    def get_backlog(self, project_id: UUID) -> list[Issue]:
        return [
            issue
            for issue in self._many("issues", Issue, project_id=str(project_id), sprint_id=None)
            if not issue.split_into
        ]

    def get_backlog_page(
        self,
        project_id: UUID,
        offset: int,
        limit: int,
        *,
        epic_id: UUID | None = None,
        without_epic: bool = False,
        label: str | None = None,
    ) -> tuple[list[Issue], int]:
        query = {
            "project_id": str(project_id),
            "sprint_id": None,
            "split_into": [],
        }
        if epic_id is not None:
            query["epic_id"] = str(epic_id)
        elif without_epic:
            query["epic_id"] = None
        if label is not None:
            query["labels"] = label.lower()
        collection = self.database["issues"]
        total = collection.count_documents(query, **self._session_options())
        pipeline = [
            {"$match": query},
            {"$set": {"_arc_order": {"$ifNull": ["$rank", "$number"]}}},
            {"$sort": {"_arc_order": 1, "id": 1}},
            {"$skip": offset},
            {"$limit": limit},
        ]
        found = collection.aggregate(pipeline, **self._session_options())
        return (
            [
                Issue.model_validate({key: value for key, value in row.items() if key != "_id"})
                for row in found
            ],
            total,
        )

    def get_project_work_logs(self, project: Project) -> list[WorkLog]:
        return self._many("work_logs", WorkLog, sprint_id={"$in": self._sprint_ids(project)})

    def get_project_work_logs_page(
        self, project: Project, offset: int, limit: int
    ) -> tuple[list[WorkLog], int]:
        sprint_ids = self._sprint_ids(project)
        query = {"sprint_id": {"$in": sprint_ids}}
        collection = self.database["work_logs"]
        total = collection.count_documents(query, **self._session_options())
        rows = (
            collection.find(query, **self._session_options())
            .sort([("logged_at", -1), ("id", -1)])
            .skip(offset)
            .limit(limit)
        )
        return (
            [
                WorkLog.model_validate({key: value for key, value in row.items() if key != "_id"})
                for row in rows
            ],
            total,
        )

    def get_project_holidays(self, project: Project) -> list[Holiday]:
        member_ids = [str(member_id) for member_id in project.member_ids]
        local = self._many(
            "holidays",
            Holiday,
            **({"project_id": str(project.id)} if project.access_policy == 2 else {}),
            **{
                "$or": [
                    {"member_id": {"$in": member_ids}},
                    {"member_id": None, "project_id": str(project.id)},
                ]
            },
        )
        from .time_off import inherited_holidays

        inherited = inherited_holidays(
            self, project, self.get_personal_holidays(project.member_ids)
        )
        if project.access_policy == 1:
            inherited = [row for row in inherited if row.source == "organization"]
        return local + inherited

    def get_personal_holidays(self, member_ids):
        return self._many(
            "holidays", Holiday, member_id={"$in": [str(actor) for actor in member_ids]}
        )

    def get_project_members(self, project: Project) -> list[Member]:
        member_ids = [str(member_id) for member_id in project.member_ids]
        members = self._many("members", Member, id={"$in": member_ids})
        found = {member.id: member for member in members}
        # Preserved in the project's own order, which is how the lead sees them.
        return [found[member_id] for member_id in project.member_ids if member_id in found]

    def get_project_members_page(
        self, project: Project, offset: int, limit: int
    ) -> tuple[list[Member], int]:
        member_ids = [str(item) for item in project.member_ids[offset : offset + limit]]
        rows = self.database["members"].find({"id": {"$in": member_ids}})
        found = {
            UUID(row["id"]): Member.model_validate(
                {key: value for key, value in row.items() if key != "_id"}
            )
            for row in rows
        }
        page = [
            found[item] for item in project.member_ids[offset : offset + limit] if item in found
        ]
        return page, len(project.member_ids)

    def get_user_projects(self, user_id: UUID) -> list[Project]:
        return self._many(
            "projects",
            Project,
            **{"$or": [{"owner_id": str(user_id)}, {"member_ids": str(user_id)}]},
        )

    def get_user_projects_page(
        self, user_id: UUID, offset: int, limit: int
    ) -> tuple[list[Project], int]:
        collection = self.database["projects"]
        query = {"$or": [{"owner_id": str(user_id)}, {"member_ids": str(user_id)}]}
        total = collection.count_documents(query)
        rows = collection.find(query).sort([("name", 1), ("id", 1)]).skip(offset).limit(limit)
        return (
            [
                Project.model_validate({key: value for key, value in row.items() if key != "_id"})
                for row in rows
            ],
            total,
        )

    def find_project_by_key(self, owner_id: UUID, key: str) -> Project | None:
        return self._one("projects", Project, owner_id=str(owner_id), key=key)

    def find_user_by_email(self, email: str) -> dict[str, str] | None:
        document = self.database["users"].find_one({"email": email.lower()})
        if document:
            document.pop("_id", None)
        return document

    def get_user(self, user_id: UUID) -> dict[str, str] | None:
        document = self.database["users"].find_one({"id": str(user_id)})
        if document:
            document.pop("_id", None)
        return document

    # -- writing ---------------------------------------------------------

    def compare_and_save_issue(self, issue: Issue, version: int) -> Issue | None:
        transaction = _mongo_transaction.get()
        if not transaction or transaction[0] is not self:
            return self._transactional_write(lambda: self.compare_and_save_issue(issue, version))
        issue.version = version + 1
        document = issue.model_dump(mode="json")
        previous = self.database["issues"].find_one(
            {"_id": str(issue.id), "version": version}, **self._session_options()
        )
        result = self.database["issues"].replace_one(
            {"_id": str(issue.id), "version": version},
            {"_id": str(issue.id), **document},
            **self._session_options(),
        )
        if result.matched_count:
            self._record_change("issues", str(issue.id), previous, document)
        return issue if result.matched_count else None

    def _write(self, collection_name: str, record) -> None:
        transaction = _mongo_transaction.get()
        if not transaction or transaction[0] is not self:
            return self._transactional_write(lambda: self._write(collection_name, record))
        document = record.model_dump(mode="json")
        previous = self.database[collection_name].find_one(
            {"_id": str(record.id)}, **self._session_options()
        )
        self.database[collection_name].replace_one(
            {"_id": str(record.id)},
            {"_id": str(record.id), **document},
            upsert=True,
            **self._session_options(),
        )
        self._record_change(collection_name, str(record.id), previous, document)

    def _record_change(self, collection_name: str, target: str, previous, following) -> None:
        if collection_name not in self.audited_collections:
            return
        previous_data = {key: value for key, value in (previous or {}).items() if key != "_id"}
        current = following if following is not None else previous_data
        if following is not None and previous is not None and previous_data == following:
            return
        if collection_name == "saved_reviews":
            subject = None
        elif collection_name in {"users", "members", "timers"}:
            subject = target
        else:
            subject = current.get("user_id") or current.get("member_id")
        project = current.get("project_id")
        if collection_name == "projects":
            project = target
        if not project and current.get("sprint_id"):
            sprint = self.database["sprints"].find_one(
                {"id": current["sprint_id"]}, **self._session_options()
            )
            project = sprint.get("project_id") if sprint else None
        organization = current.get("organization_id")
        if collection_name == "organizations":
            organization = target
        if not organization and project:
            project_record = self.database["projects"].find_one(
                {"id": project}, **self._session_options()
            )
            organization = project_record.get("organization_id") if project_record else None
        attribution = audit_context.get() or {}
        operation = (
            "created"
            if previous is None and following is not None
            else ("deleted" if following is None else "updated")
        )
        fields = sorted(
            key
            for key in set(previous_data) | set(following or {})
            if key in self.audited_fields and previous_data.get(key) != (following or {}).get(key)
        )
        self.database["audit_log"].insert_one(
            {
                "id": str(uuid4()),
                "at": datetime.now(UTC),
                "actor_id": attribution.get("actor") or None,
                "subject_id": subject,
                "organization_id": organization,
                "project_id": project,
                "collection": collection_name,
                "target_id": target,
                "operation": operation,
                "visibility": (
                    "organization"
                    if collection_name in self.shared_audit_collections
                    else "personal"
                ),
                "changed_fields": fields,
                "request_id": attribution.get("request"),
            },
            **self._session_options(),
        )

    def audit_page(self, *, actor=None, organization=None, collection=None, before=None, limit=40):
        clauses = []
        if organization is not None:
            clauses.append({"organization_id": str(organization), "visibility": "organization"})
        elif actor is not None:
            clauses.append({"$or": [{"actor_id": str(actor)}, {"subject_id": str(actor)}]})
        else:
            raise ValueError("An audit scope is required")
        if collection:
            clauses.append({"collection": collection})
        if before:
            clauses.append(
                {
                    "$or": [
                        {"at": {"$lt": before[0]}},
                        {"at": before[0], "id": {"$lt": before[1]}},
                    ]
                }
            )
        query = {"$and": clauses} if len(clauses) > 1 else clauses[0]
        rows = list(
            self.database["audit_log"]
            .find(query, **self._session_options())
            .sort([("at", -1), ("id", -1)])
            .limit(min(100, max(1, limit)) + 1)
        )
        events = [{key: value for key, value in row.items() if key != "_id"} for row in rows]
        for event in events:
            at = event.get("at")
            if isinstance(at, datetime) and at.tzinfo is None:
                event["at"] = at.replace(tzinfo=UTC)
        return events

    def _put(self, collection_name: str, record):
        self._write(collection_name, record)
        return record  # Nothing is mirrored, so there is no local copy to update.

    def add_user(self, user: dict[str, str]) -> dict[str, str]:
        transaction = _mongo_transaction.get()
        if not transaction or transaction[0] is not self:
            return self._transactional_write(lambda: self.add_user(user))
        previous = self.database["users"].find_one({"_id": user["id"]}, **self._session_options())
        self.database["users"].replace_one(
            {"_id": user["id"]},
            {"_id": user["id"], **user},
            upsert=True,
            **self._session_options(),
        )
        self._record_change("users", user["id"], previous, user)
        return user

    def _delete(self, collection_name: str, record_id: UUID) -> None:
        transaction = _mongo_transaction.get()
        if not transaction or transaction[0] is not self:
            return self._transactional_write(lambda: self._delete(collection_name, record_id))
        previous = self.database[collection_name].find_one(
            {"_id": str(record_id)}, **self._session_options()
        )
        self.database[collection_name].delete_one(
            {"_id": str(record_id)}, **self._session_options()
        )
        if previous:
            self._record_change(collection_name, str(record_id), previous, None)

    def delete_invitation(self, invitation_id: UUID) -> None:
        self._delete("invitations", invitation_id)

    def delete_holiday(self, holiday_id: UUID) -> None:
        self._delete("holidays", holiday_id)

    def delete_issue(self, issue_id: UUID) -> None:
        self._delete("issues", issue_id)

    def delete_sprint(self, sprint_id: UUID) -> None:
        self._delete("sprints", sprint_id)

    def delete_where(self, collection_name: str, **fields) -> None:
        transaction = _mongo_transaction.get()
        if not transaction or transaction[0] is not self:
            return self._transactional_write(lambda: self.delete_where(collection_name, **fields))
        query = {
            name: str(value) if isinstance(value, UUID) else value for name, value in fields.items()
        }
        targets = list(self.database[collection_name].find(query, **self._session_options()))
        self.database[collection_name].delete_many(query, **self._session_options())
        for previous in targets:
            target = str(previous.get("id", previous.get("_id")))
            self._record_change(collection_name, target, previous, None)

    def delete_user(self, user_id: UUID) -> None:
        transaction = _mongo_transaction.get()
        if not transaction or transaction[0] is not self:
            return self._transactional_write(lambda: self.delete_user(user_id))
        actor = str(user_id)
        self.database["audit_log"].delete_many(
            {"visibility": "personal", "$or": [{"actor_id": actor}, {"subject_id": actor}]},
            **self._session_options(),
        )
        self.database["audit_log"].update_many(
            {"actor_id": actor}, {"$set": {"actor_id": None}}, **self._session_options()
        )
        self.database["audit_log"].update_many(
            {"subject_id": actor}, {"$set": {"subject_id": None}}, **self._session_options()
        )
        self.database["audit_log"].update_many(
            {"target_id": actor, "collection": {"$in": ["users", "members", "timers"]}},
            {"$set": {"target_id": None}},
            **self._session_options(),
        )
        user = self.database["users"].find_one({"id": actor}, **self._session_options())
        self.database["users"].delete_one({"id": actor}, **self._session_options())
        if user:
            self.database["audit_log"].insert_one(
                {
                    "id": str(uuid4()),
                    "at": datetime.now(UTC),
                    "actor_id": None,
                    "subject_id": None,
                    "organization_id": None,
                    "project_id": None,
                    "collection": "users",
                    "target_id": None,
                    "operation": "deleted",
                    "visibility": "personal",
                    "changed_fields": [],
                    "request_id": (audit_context.get() or {}).get("request"),
                },
                **self._session_options(),
            )

    def delete_memory(self, memory_id: UUID) -> None:
        self._delete("memories", memory_id)

    def delete_work_entry(self, entry_id: UUID) -> None:
        self._delete("work_entries", entry_id)

    def delete_goal(self, goal_id: UUID) -> None:
        self._delete("goals", goal_id)

    def delete_comment(self, comment_id: UUID) -> None:
        self._delete("comments", comment_id)

    def delete_epic(self, epic_id: UUID) -> None:
        self._delete("epics", epic_id)

    def get_notifications(self, user_id: UUID, limit: int = 50) -> tuple[int, list[Notification]]:
        # ponytail: kept until the account goes. Records are saved with their
        # dates as text, which a Mongo expiry index cannot read, so pruning old
        # read ones is a query to add when an inbox grows large enough to matter.
        mine = self.database["notifications"]
        unread = mine.count_documents({"user_id": str(user_id), "read": False})
        newest = mine.find({"user_id": str(user_id)}).sort("created_at", -1).limit(limit)
        return unread, [Notification.model_validate(document) for document in newest]

    def mark_read(self, user_id: UUID, ids: list[UUID] | None) -> None:
        transaction = _mongo_transaction.get()
        if not transaction or transaction[0] is not self:
            return self._transactional_write(lambda: self.mark_read(user_id, ids))
        query: dict = {"user_id": str(user_id), "read": False}
        if ids is not None:
            query["id"] = {"$in": [str(note_id) for note_id in ids]}
        previous = list(self.database["notifications"].find(query, **self._session_options()))
        self.database["notifications"].update_many(query, {"$set": {"read": True}})
        for document in previous:
            following = {key: value for key, value in document.items() if key != "_id"}
            following["read"] = True
            self._record_change("notifications", str(document.get("id")), document, following)


def build_store() -> MemoryStore:
    """Build the configured store.

    A durable database that cannot be reached is fatal on purpose: falling back
    to memory would accept writes and lose them on the next restart. Refuse
    ambiguous configuration instead of silently choosing one database and
    leaving the other application's records behind.
    """
    if settings.database_url and settings.mongodb_url:
        raise RuntimeError("Configure exactly one durable database: DATABASE_URL or MONGODB_URL")
    if settings.database_url:
        from .postgres_store import PostgresStore

        return PostgresStore(settings.database_url, migrate=settings.database_auto_migrate)
    if not settings.mongodb_url:
        return MemoryStore()
    return MongoStore()


store = build_store()
