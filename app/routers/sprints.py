import re
from collections import Counter, defaultdict
from datetime import UTC, date, datetime, timedelta
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from .. import ratelimit
from ..calculations import build_member_summary
from ..config import settings
from ..delivery import drain_outbox, queue_assignments
from ..dependencies import (
    current_user,
    is_lead,
    is_manager_of,
    is_org_admin,
    project_today,
    require_delivery_lead,
    require_open_project_sprint,
    require_project_member,
    require_project_sprint,
)
from ..dependencies_graph import would_cycle
from ..forecast import build_forecast, finish_chance
from ..images import validate_avatar
from ..insights import build_burndown, build_signals, story_risks
from ..memory import event
from ..models import (
    AssignmentPlan,
    BoardColumn,
    Comment,
    CommentPost,
    CommentView,
    Forecast,
    Holiday,
    HolidayCreate,
    Issue,
    IssueCreate,
    IssueType,
    IssueUpdate,
    IssueWithComments,
    Member,
    MemberSprintSummary,
    MemberUpdate,
    MemoryKind,
    MutationReceipt,
    PlanApply,
    PlanApproval,
    PlanFeedbackCounts,
    PlanFeedbackItem,
    PlanOutcomeCounts,
    Project,
    ProjectHistory,
    Sprint,
    SprintCapacitySnapshot,
    SprintClose,
    SprintCloseReport,
    SprintCreate,
    SprintCreation,
    SprintNarrative,
    SprintStandup,
    SprintSummary,
    SprintTotals,
    SprintUpdate,
    SustainabilitySprint,
    WorkLog,
    WorkLogCreate,
    WorkStatus,
)
from ..mutations import fingerprint, replay, replay_receipt
from ..narrator import narrate
from ..notify import mentioned, tell_assigned, tell_comment
from ..planner import DEFAULT_HEADROOM, build_plan, hours_per_point
from ..planning_review import check_plan_capacity, planning_revision
from ..standup import build_standup
from ..store import store
from ..transactions import atomic_write
from ..workspace_models import CommentDraftRecord
from ..writer import carried_issues
from .epics import check_epic
from .timers import settle_issue_timers

router = APIRouter(tags=["sprints"])


class PendingCommentDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    text: str = Field(min_length=1, max_length=4000)


class CommentDraftSave(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    text: str = Field(max_length=4000)
    revision: str = Field(min_length=1, max_length=200)
    updated_at: float = Field(alias="updatedAt", ge=0)
    pending: PendingCommentDraft | None = None
    settled_operation: UUID | None = None


class CompletionRepair(BaseModel):
    model_config = ConfigDict(extra="forbid")

    completed_on: date
    expected_version: int = Field(ge=1)


@router.post("/projects/{project_id}/sprints", response_model=Sprint, status_code=201)
@atomic_write(lambda: store)
def create_project_sprint(
    project_id: UUID, payload: SprintCreation, user: dict[str, str] = Depends(current_user)
) -> Sprint:
    project = require_project_member(project_id, user)
    require_delivery_lead(project, user)
    body = payload.model_dump(mode="json", exclude={"operation_id"})
    digest = fingerprint("sprint_create", body)
    if payload.operation_id:
        previous = replay_receipt(payload.operation_id, project_id, user, "sprint_create", digest)
        if previous is not None:
            return previous.sprint
    sprint = store.add_sprint(Sprint(project_id=project_id, **body))
    store.record(project_id, user, f"{user['name']} started {sprint.name}", "success")
    if payload.operation_id:
        store.save_mutation(
            MutationReceipt(
                id=payload.operation_id,
                project_id=project_id,
                actor_id=UUID(user["id"]),
                kind="sprint_create",
                fingerprint=digest,
                sprint=sprint,
            )
        )
    return sprint


@router.get("/projects/{project_id}/sprints", response_model=list[Sprint])
def list_project_sprints(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[Sprint]:
    require_project_member(project_id, user)
    sprints, total = store.get_project_sprints_page(project_id, offset, limit)
    response.headers["X-Total-Count"] = str(total)
    response.headers["X-Has-More"] = str(offset + len(sprints) < total).lower()
    return sprints


@router.post("/projects/{project_id}/holidays", response_model=Holiday, status_code=201)
def create_project_holiday(
    project_id: UUID, payload: HolidayCreate, user: dict[str, str] = Depends(current_user)
) -> Holiday:
    actor = UUID(user["id"])
    holiday = Holiday(project_id=project_id, **payload.model_dump())

    def apply():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        project = require_project_member(project_id, fresh)
        if project.access_policy == 2 and not is_org_admin(project, fresh):
            raise HTTPException(
                status_code=403,
                detail=(
                    "Only an organization admin can assign holidays; request personal leave instead"
                ),
            )
        if holiday.member_id and holiday.member_id not in project.member_ids:
            raise HTTPException(status_code=400, detail="Member is not part of the project")
        saved = store.add_holiday(holiday)
        who = store.get_member(holiday.member_id) if holiday.member_id else None
        return saved, fresh, who

    holiday, fresh, who = store.atomic(apply)
    when = f"{holiday.start_date:%d %b}" + (
        f" to {holiday.end_date:%d %b}" if holiday.end_date != holiday.start_date else ""
    )
    store.record(
        project_id,
        fresh,
        f"Everyone is off {'half of ' if holiday.half_day else ''}{when} for {holiday.reason}"
        if not payload.member_id
        else f"{who.name if who else 'A teammate'} is away "
        + ("half of " if holiday.half_day else "")
        + when,
        "warning",
    )
    return holiday


@router.get("/projects/{project_id}/issues", response_model=list[Issue])
def list_project_issues(
    project_id: UUID,
    response: Response,
    assignee_id: UUID | None = None,
    completed_since: date | None = None,
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[Issue]:
    """Stories across the project, optionally narrowed to one owner, to recent
    work, or to a search.

    The workspace no longer reads all of them: the board takes its sprint from
    .../sprints/{id}/issues and the history views take .../history. What it
    asks for here is your own recently finished work, for journal suggestions,
    and whatever ⌘K is looking for -- which the loaded page of the backlog and
    the running sprint alone could not find.

    `q` matches a story's key exactly (ATL-12, which is what comment emails
    quote), then its title, then its description, best first.
    """
    project = require_project_member(project_id, user)
    issues, total = store.get_project_issues_page(
        project.id,
        project.key,
        offset,
        limit,
        assignee_id=assignee_id,
        completed_since=completed_since,
        query_text=q,
    )
    response.headers["X-Total-Count"] = str(total)
    return issues


@router.get("/projects/{project_id}/history", response_model=ProjectHistory)
def get_project_history(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> ProjectHistory:
    """What analytics and the sprint list draw, without sending them every story.

    The workspace used to fetch every issue the project ever had just to add up
    done points per sprint: 400 KB for a year of work, re-read after every card
    drag. These are those sums -- a row per sprint and a figure per person.
    """
    project = require_project_member(project_id, user)
    # Work carried out of a closed sprint still counts as its unfinished stories.
    totals = {}
    for sprint in store.get_project_sprints(project_id):
        carried, points = carried_out(sprint)
        totals[sprint.id] = SprintTotals(
            sprint_id=sprint.id, stories=carried, carried_stories=carried, carried_points=points
        )
    # ponytail: reads every issue and log to add them up. A $group pipeline in
    # Mongo when a project has enough history for the read itself to show.
    for issue in store.get_project_issues(project):
        row = totals.get(issue.sprint_id)
        if row is None:
            continue  # Backlog: not part of any sprint's history.
        row.stories += 1
        if issue.status is WorkStatus.DONE:
            row.done_stories += 1
            row.delivered_points += issue.story_points
    project_logs = store.get_project_work_logs(project)
    hours: dict[UUID, float] = defaultdict(float)
    for log in project_logs:
        hours[log.member_id] += log.hours_worked
    sprints = {sprint.id: sprint for sprint in store.get_project_sprints(project_id)}
    members = {member.id: member for member in store.get_project_members(project)}
    issues = store.get_project_issues(project)
    sustainability = []
    for sprint in sprints.values():
        working_days = sum(
            1
            for offset in range((sprint.end_date - sprint.start_date).days + 1)
            if (sprint.start_date + timedelta(days=offset)).weekday() < 5
        )
        for member_id, member in members.items():
            mine = [
                issue
                for issue in issues
                if issue.sprint_id == sprint.id and issue.assignee_id == member_id
            ]
            logged = sum(
                log.hours_worked
                for log in project_logs
                if log.sprint_id == sprint.id and log.member_id == member_id
            )
            if not mine and not logged:
                continue
            available = working_days * member.capacity_hours_per_day
            workstreams = {
                (issue.labels[0].lower() if issue.labels else issue.issue_type.value)
                for issue in mine
            }
            sustainability.append(
                SustainabilitySprint(
                    sprint_id=sprint.id,
                    member_id=member_id,
                    utilization_percent=round(logged / available * 100, 1) if available else 0,
                    story_count=len(mine),
                    workstreams=len(workstreams),
                    maintenance_points=sum(
                        issue.story_points
                        for issue in mine
                        if issue.issue_type in {IssueType.BUG, IssueType.TASK}
                    ),
                )
            )
    return ProjectHistory(
        sprints=list(totals.values()),
        hours_by_member=dict(hours),
        sustainability=sustainability,
    )


@router.get("/projects/{project_id}/backlog", response_model=list[Issue])
def list_project_backlog(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    epic_id: UUID | None = None,
    without_epic: bool = False,
    label: str | None = Query(default=None, min_length=1, max_length=40),
    user: dict[str, str] = Depends(current_user),
) -> list[Issue]:
    """Stories collected but not yet scheduled into any sprint, in the order they arrived.

    That order is the rank an imported Jira file was in, so it is kept rather
    than turned newest-first. An import can put thousands here and the
    workspace re-reads the backlog after every change, so it asks for a page;
    X-Total-Count says how many there are in all, which is what lets it offer
    the rest.
    """
    require_project_member(project_id, user)
    backlog, total = store.get_backlog_page(
        project_id,
        offset,
        limit,
        epic_id=epic_id,
        without_epic=without_epic,
        label=label.strip().lower() if label else None,
    )
    response.headers["X-Total-Count"] = str(total)
    return backlog


@router.get("/projects/{project_id}/holidays", response_model=list[Holiday])
def list_project_holidays(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[Holiday]:
    """Booked leave for everyone on the project.

    The calendar and the planner both need this; without it the frontend had no
    way to show who is away.
    """
    project = require_project_member(project_id, user)
    holidays = [
        holiday
        if project.access_policy == 1
        or not holiday.member_id
        or str(holiday.member_id) == user["id"]
        or is_manager_of(project, user, holiday.member_id)
        else holiday.model_copy(update={"reason": "Leave"})
        for holiday in store.get_project_holidays(project)
    ]
    response.headers["X-Total-Count"] = str(len(holidays))
    return holidays[offset : offset + limit]


@router.delete("/projects/{project_id}/holidays/{holiday_id}", status_code=204)
def delete_project_holiday(
    project_id: UUID, holiday_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    actor = UUID(user["id"])

    def apply():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        project = require_project_member(project_id, fresh)
        holiday = store.get_holiday(holiday_id)
        ours = holiday and (
            holiday.project_id == project_id
            and (holiday.member_id in project.member_ids if holiday.member_id else True)
        )
        if not ours:
            raise HTTPException(status_code=404, detail="Holiday not found")
        if project.access_policy == 2 and not is_org_admin(project, fresh):
            raise HTTPException(
                status_code=403, detail="Only an organization admin can remove assigned holidays"
            )
        request = store.get_leave_request(holiday_id)
        if request and request.status == "approved":
            raise HTTPException(status_code=409, detail="Cancel approved leave through its request")
        store.delete_holiday(holiday_id)

    store.atomic(apply)


@router.post("/projects/{project_id}/work-logs", response_model=WorkLog, status_code=201)
def create_project_work_log(
    project_id: UUID, payload: WorkLogCreate, user: dict[str, str] = Depends(current_user)
) -> WorkLog:
    actor = UUID(user["id"])

    def apply():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        project, _ = require_open_project_sprint(project_id, payload.sprint_id, fresh)
        if payload.member_id not in project.member_ids:
            raise HTTPException(status_code=400, detail="Member is not part of the project")
        return store.add_work_log(WorkLog(**payload.model_dump())), fresh

    log, fresh = store.atomic(apply)
    store.record(project_id, fresh, f"{fresh['name']} logged {log.hours_worked:g}h on {log.title}")
    return log


@router.get("/projects/{project_id}/work-logs", response_model=list[WorkLog])
def list_project_work_logs(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[WorkLog]:
    project = require_project_member(project_id, user)
    logs, total = store.get_project_work_logs_page(project, offset, limit)
    response.headers["X-Total-Count"] = str(total)
    return logs


@router.get("/projects/{project_id}/sprints/{sprint_id}/summary", response_model=SprintSummary)
def get_project_sprint_summary(
    project_id: UUID, sprint_id: UUID, user: dict[str, str] = Depends(current_user)
) -> SprintSummary:
    return _summarise(*require_project_sprint(project_id, sprint_id, user))


@router.get("/projects/{project_id}/completion-gaps")
def completion_gaps(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[dict]:
    """Legacy finished stories that need a reviewed date before burndown can use them."""
    project = require_project_member(project_id, user)
    require_delivery_lead(project, user)
    sprints = {sprint.id: sprint for sprint in store.get_project_sprints(project_id)}
    rows = []
    for issue in store.get_project_issues(project):
        sprint = sprints.get(issue.sprint_id)
        if issue.status is not WorkStatus.DONE or issue.completed_on or not sprint:
            continue
        rows.append(
            {
                "issue_id": issue.id,
                "title": issue.title,
                "number": issue.number,
                "version": issue.version,
                "sprint_id": sprint.id,
                "sprint_name": sprint.name,
                "start_date": sprint.start_date,
                "end_date": sprint.end_date,
                "suggested_on": sprint.end_date,
            }
        )
    rows = sorted(rows, key=lambda row: (row["end_date"], row["number"]), reverse=True)
    response.headers["X-Total-Count"] = str(len(rows))
    return rows[offset : offset + limit]


@router.post("/projects/{project_id}/completion-gaps/{issue_id}", response_model=Issue)
def repair_completion_gap(
    project_id: UUID,
    issue_id: UUID,
    payload: CompletionRepair,
    user: dict[str, str] = Depends(current_user),
) -> Issue:
    project = require_project_member(project_id, user)
    require_delivery_lead(project, user)

    def attempt():
        issue = store.get_issue(issue_id)
        if not issue or issue.project_id != project_id:
            raise HTTPException(404, "Story not found")
        sprint = store.get_sprint(issue.sprint_id) if issue.sprint_id else None
        if not sprint or sprint.project_id != project_id:
            raise HTTPException(409, "This story has no sprint completion window")
        if issue.status is not WorkStatus.DONE:
            raise HTTPException(409, "Only finished stories need a completion date")
        if issue.completed_on:
            if issue.completed_on == payload.completed_on:
                return issue, False
            raise HTTPException(409, "This story already has a completion date")
        if issue.version != payload.expected_version:
            raise HTTPException(409, "This story changed; refresh before repairing its date")
        if not sprint.start_date <= payload.completed_on <= sprint.end_date:
            raise HTTPException(422, "Completion date must fall within the story's sprint")
        updated = issue.model_copy(
            update={"completed_on": payload.completed_on, "version": issue.version + 1}
        )
        store.save_issue(updated)
        return updated, True

    saved, changed = store.atomic(attempt)
    if changed:
        store.record(
            project_id, user, f"{user['name']} restored the completion date for {saved.title}"
        )
    return saved


def _summarise(project, sprint: Sprint) -> SprintSummary:
    holidays = store.get_project_holidays(project)
    work_logs = store.get_sprint_work_logs(sprint)
    issues = store.get_sprint_issues(sprint.id)
    today = project_today(project)
    current_members = {member.id: member for member in store.get_project_members(project)}
    members = [
        build_member_summary(sprint, member, holidays, work_logs, issues)
        for member in current_members.values()
    ]
    # Whoever has left the project but worked in this sprint. Without them, a
    # closed sprint quietly lost the work they did the moment they moved on.
    worked = {issue.assignee_id for issue in issues} | {log.member_id for log in work_logs}
    for member_id in worked - set(project.member_ids) - {None}:
        gone = store.get_member(member_id)
        if gone:
            members.append(
                build_member_summary(sprint, gone, holidays, work_logs, issues, former=True)
            )
    if sprint.closed_at and sprint.closed_capacity:
        live = {row.member_id: row for row in members}
        frozen = []
        for snapshot in sprint.closed_capacity:
            row = live.get(snapshot.member_id)
            member = current_members.get(snapshot.member_id) or store.get_member(snapshot.member_id)
            hours = sum(
                log.hours_worked for log in work_logs if log.member_id == snapshot.member_id
            )
            points = sum(
                issue.story_points
                for issue in issues
                if issue.assignee_id == snapshot.member_id and issue.status is WorkStatus.DONE
            )
            frozen.append(
                MemberSprintSummary(
                    member_id=snapshot.member_id,
                    member_name=member.name
                    if member
                    else row.member_name
                    if row
                    else "A former member",
                    working_days=snapshot.working_days,
                    holiday_days=snapshot.holiday_days,
                    available_hours=snapshot.available_hours,
                    meeting_hours=snapshot.meeting_hours,
                    focus_hours=snapshot.focus_hours,
                    hours_worked=round(hours, 2),
                    story_points_completed=points,
                    utilization_percent=(
                        round(hours / snapshot.available_hours * 100, 1)
                        if snapshot.available_hours
                        else 0
                    ),
                    former=snapshot.member_id not in project.member_ids,
                )
            )
        members = frozen
    total_available = round(sum(member.available_hours for member in members), 2)
    total_worked = round(sum(member.hours_worked for member in members), 2)
    completed_points = sum(
        issue.story_points for issue in issues if issue.status is WorkStatus.DONE
    )
    completion = completed_points / sprint.committed_story_points * 100
    burndown = build_burndown(sprint, issues, today, carried_out(sprint)[1])
    return SprintSummary(
        sprint=sprint,
        total_available_hours=total_available,
        total_hours_worked=total_worked,
        committed_story_points=sprint.committed_story_points,
        completed_story_points=completed_points,
        completion_percent=round(completion, 1),
        members=members,
        scoped_story_points=sum(issue.story_points for issue in issues),
        burndown=burndown,
        signals=build_signals(
            sprint,
            members,
            issues,
            burndown,
            today,
            store.get_project_issues(project),
            # The project's logs, not the sprint's: the rate the planner used.
            hours_per_point(
                store.get_project_work_logs(project), store.get_project_issues(project)
            ),
            _risks(project, issues),
        ),
        ai_summary=(
            f"The team completed {completed_points} of {sprint.committed_story_points} "
            f"story points and logged {total_worked} of {total_available} available hours."
        ),
        finish_chance=None
        if sprint.closed_at
        else finish_chance(
            sprint, store.get_project_sprints(project.id), store.get_project_issues(project), today
        ),
    )


@router.get("/projects/{project_id}/sprints/{sprint_id}/narrative", response_model=SprintNarrative)
def get_project_sprint_narrative(
    project_id: UUID, sprint_id: UUID, user: dict[str, str] = Depends(current_user)
) -> SprintNarrative:
    """A written read on the sprint, from the same facts the summary reports.

    The model call is cached on those facts, so repeated views of an unchanged
    sprint cost nothing, and a rule-based narrative stands in when it is
    unavailable. Check `generated_by` to see which one you got.
    """
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    summary = _summarise(project, sprint)
    return narrate(
        sprint=sprint,
        members=summary.members,
        signals=summary.signals,
        burndown=summary.burndown,
        scoped_story_points=summary.scoped_story_points,
        completion_percent=summary.completion_percent,
        today=project_today(project),
        carried=carried_out(sprint)[0],
    )


# The close event's own words: "...; 1 unfinished story (3 points) went to the backlog."
CLOSE_EVENT = re.compile(r"(\d+) unfinished (?:story|stories) \((\d+) points\)")


def carried_out(sprint: Sprint) -> tuple[int, int]:
    """Stories and points a closed sprint left unfinished: one answer for every screen.

    Closing records the carried stories on the sprint. Sprints closed before
    that field existed have an empty list, but their close event still says
    how many stories and points moved on, so that is read instead.
    """
    if not sprint.closed_at:
        return 0, 0
    if sprint.carried_issue_ids:
        issues = [store.get_issue(issue_id) for issue_id in sprint.carried_issue_ids]
        return len(sprint.carried_issue_ids), sum(i.story_points for i in issues if i)
    closes = [
        memory
        for memory in store.get_project_memories(sprint.project_id)
        if memory.kind is MemoryKind.EVENT
        and memory.summary.startswith(f"{sprint.name} ")
        and "closed having delivered" in memory.summary
    ]
    if not closes:
        return 0, 0
    # Two sprints can share a name: the event written nearest the close is this one's.
    nearest = min(closes, key=lambda memory: abs(memory.created_at - sprint.closed_at))
    found = CLOSE_EVENT.search(nearest.summary)
    return (int(found[1]), int(found[2])) if found else (0, 0)


@router.get(
    "/projects/{project_id}/sprints/{sprint_id}/issues", response_model=list[IssueWithComments]
)
def list_project_sprint_issues(
    project_id: UUID,
    sprint_id: UUID,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    include_carried: bool = False,
    user: dict[str, str] = Depends(current_user),
) -> list[IssueWithComments]:
    """The sprint's stories, each with how many comments it has, which is what
    the board shows so a question on a story is seen without opening it.

    `include_carried` adds what a closed sprint handed on unfinished, for its
    ledger; the board never wants those."""
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    issues = store.get_sprint_issues(sprint_id)
    if include_carried:
        issues += carried_issues(project_id, sprint)
    response.headers["X-Total-Count"] = str(len(issues))
    issues = issues[offset : offset + limit]
    said = Counter(comment.issue_id for comment in store.get_comments_on([i.id for i in issues]))
    risks = _risks(project, issues)
    return [
        IssueWithComments(
            **issue.model_dump(), comment_count=said[issue.id], risk=risks.get(issue.id)
        )
        for issue in issues
    ]


def _risks(project: Project, issues: list[Issue]) -> dict[UUID, str]:
    """Which of these stories have run long, judged by this team's own pace."""
    daily = {
        member.id: member.capacity_hours_per_day for member in store.get_project_members(project)
    }
    rate = hours_per_point(store.get_project_work_logs(project), store.get_project_issues(project))
    return story_risks(issues, daily, rate, project_today(project))


def _column_for_issue(project: Project, issue: Issue) -> BoardColumn | None:
    """Resolve legacy issues without a stored column to their state's first column."""
    if issue.column:
        return next((column for column in project.columns if column.id == issue.column), None)
    return next((column for column in project.columns if column.status is issue.status), None)


def _check_wip_limit(
    project: Project, target: Issue, existing_issue_id: UUID | None = None
) -> None:
    """Reject sprint-board writes that would put one more story over a limit.

    Backlog intake is intentionally unlimited; callers invoke this for a new
    story only when it is entering a sprint. Explicit board moves are checked
    even when the story is being returned to the backlog.
    """
    column = _column_for_issue(project, target)
    if column is None or column.limit is None:
        return
    occupied = 0
    for issue in store.get_project_issues(project):
        if issue.id == existing_issue_id or issue.split_into:
            continue
        issue_column = _column_for_issue(project, issue)
        if issue_column and issue_column.id == column.id:
            occupied += 1
    if occupied >= column.limit:
        raise HTTPException(
            status_code=409,
            detail=f"Column '{column.name}' is at its WIP limit of {column.limit}",
        )


def _check_move(project_id: UUID, issue: Issue, fields: dict, user: dict[str, str]) -> str | None:
    """Where a story is being moved, as the activity feed says it, or None.

    Only an open sprint of this project takes work, and a closed sprint's
    stories are its record, so neither end of a move may be closed. Moving a
    story used to be silently ignored: the field was dropped on the way in.
    """
    if "sprint_id" not in fields or fields["sprint_id"] == issue.sprint_id:
        return None
    if issue.sprint_id:
        _, current = require_project_sprint(project_id, issue.sprint_id, user)
        if current.closed_at:
            raise HTTPException(status_code=409, detail="This story belongs to a closed sprint")
    if fields["sprint_id"] is None:
        return "back to the backlog"
    _, target = require_project_sprint(project_id, fields["sprint_id"], user)
    if target.closed_at:
        raise HTTPException(status_code=409, detail="That sprint is closed")
    return f"into {target.name}"


def _check_blockers(project_id: UUID, issue_id: UUID, blockers: list[UUID]) -> None:
    """Every blocker must be a real story in this project, and add no loop."""
    project = store.get_project(project_id)
    known = {issue.id: issue for issue in store.get_project_issues(project)}
    for blocker_id in blockers:
        if blocker_id not in known:
            raise HTTPException(status_code=400, detail="A blocking story is not in this project")
    if would_cycle(issue_id, blockers, known):
        raise HTTPException(
            status_code=400,
            detail="That would make two stories wait on each other, so neither could start",
        )


@router.post("/projects/{project_id}/issues", response_model=Issue, status_code=201)
def create_project_issue(
    project_id: UUID,
    payload: IssueCreate,
    background_tasks: BackgroundTasks,
    user: dict[str, str] = Depends(current_user),
) -> Issue:
    actor = UUID(user["id"])
    issue = Issue(project_id=project_id, **payload.model_dump())

    def apply():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        project = require_project_member(project_id, fresh)
        if store.project_issue_count(project.id) >= settings.max_stories_per_project:
            raise HTTPException(status_code=422, detail="This project has reached its story limit")
        if issue.sprint_id:
            project, sprint = require_open_project_sprint(project_id, issue.sprint_id, fresh)
            sprint_name = sprint.name
        else:
            sprint_name = "the backlog"
        if issue.assignee_id and issue.assignee_id not in project.member_ids:
            raise HTTPException(status_code=400, detail="Assignee is not part of the project")
        check_epic(project_id, issue.epic_id)
        if issue.blocked_by:
            _check_blockers(project_id, issue.id, issue.blocked_by)
        if issue.status is WorkStatus.DONE:
            issue.completed_on = project_today(project)
        if issue.status is WorkStatus.IN_PROGRESS:
            issue.started_on = project_today(project)
        if issue.sprint_id is not None:
            _check_wip_limit(project, issue)
        return store.add_issue(issue), fresh, project, sprint_name

    saved, fresh, project, sprint_name = store.atomic(apply)
    store.record(
        project_id,
        fresh,
        f"{fresh['name']} added {saved.title} to {sprint_name}",
        "success",
    )
    if saved.assignee_id:
        background_tasks.add_task(
            tell_assigned,
            project,
            actor,
            sprint_name,
            {saved.assignee_id: [saved]},
        )
    return saved


@router.patch("/projects/{project_id}/issues/{issue_id}", response_model=Issue)
def update_project_issue(
    project_id: UUID,
    issue_id: UUID,
    payload: IssueUpdate,
    background_tasks: BackgroundTasks,
    user: dict[str, str] = Depends(current_user),
) -> Issue:
    project = require_project_member(project_id, user)
    issue = store.get_issue(issue_id)
    if not issue or issue.project_id != project_id:
        raise HTTPException(status_code=404, detail="Issue not found")
    if "assignee_id" in payload.model_fields_set and payload.assignee_id != issue.assignee_id:
        require_delivery_lead(project, user)
    if issue.split_into:
        raise HTTPException(status_code=409, detail="This original story is kept as split history")
    if issue.sprint_id:
        require_open_project_sprint(project_id, issue.sprint_id, user)
    if payload.assignee_id and payload.assignee_id not in project.member_ids:
        raise HTTPException(status_code=400, detail="Assignee is not part of the project")
    fields = payload.model_dump(exclude_unset=True)
    expected = fields.pop("expected_version", None)
    if expected is not None and expected != issue.version:
        raise HTTPException(
            status_code=409,
            detail=(
                "Someone else changed this story while you were editing it. "
                "Reopen it to see their version."
            ),
        )
    if "blocked_by" in fields:
        _check_blockers(project_id, issue.id, fields["blocked_by"] or [])
    if "labels" in fields:
        fields["labels"] = fields["labels"] or []
    if "checklist" in fields:
        fields["checklist"] = payload.checklist or []  # parsed items, not dicts
    if fields.get("column") is not None:
        column = next((c for c in project.columns if c.id == fields["column"]), None)
        if column is None:
            raise HTTPException(status_code=400, detail="That column is not on this board")
        fields["status"] = column.status
    elif "status" in fields:
        fields["column"] = None  # the first column of its new state
    candidate = issue.model_copy(update=fields)
    current_column = _column_for_issue(project, issue)
    target_column = _column_for_issue(project, candidate)
    if target_column and target_column.id != (current_column.id if current_column else None):
        _check_wip_limit(project, candidate, existing_issue_id=issue.id)
    check_epic(project_id, fields.get("epic_id"))
    moved_to = _check_move(project_id, issue, fields, user)
    # MemoryStore returns a shared object; edit a copy so a rejected write
    # cannot mutate the stored version before the conditional save.
    issue = issue.model_copy(deep=True)
    read_version = issue.version
    was_done = issue.status is WorkStatus.DONE
    previous_owner = issue.assignee_id
    for field, value in fields.items():
        setattr(issue, field, value)
    if "completed_on" in fields:
        pass  # The caller said when it was finished; do not overwrite it.
    elif issue.status is WorkStatus.DONE and issue.completed_on is None:
        issue.completed_on = project_today(project)
    elif issue.status is not WorkStatus.DONE:
        issue.completed_on = None
    # When work started, which is what says a story has run long. Kept through
    # done; back to "to do" means it stopped, so the clock starts again.
    if issue.status is WorkStatus.IN_PROGRESS and issue.started_on is None:
        issue.started_on = project_today(project)
    elif issue.status is WorkStatus.TODO:
        issue.started_on = None
    actor = UUID(user["id"])

    def save_if_still_authorized():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        current_project = require_project_member(project_id, fresh)
        current = store.get_issue(issue_id)
        if not current or current.project_id != project_id:
            raise HTTPException(status_code=404, detail="Issue not found")
        if "assignee_id" in fields and fields["assignee_id"] != current.assignee_id:
            require_delivery_lead(current_project, fresh)
        if issue.assignee_id and issue.assignee_id not in current_project.member_ids:
            raise HTTPException(status_code=400, detail="Assignee is not part of the project")
        if moved_to is not None:
            # Settlement and the move share one transaction. Timed work is
            # still attributed to the sprint it ran in if the move succeeds.
            settle_issue_timers(project_id, [issue.id])
        return store.compare_and_save_issue(issue, read_version)

    saved = store.atomic(save_if_still_authorized)
    if saved is None:
        raise HTTPException(
            status_code=409,
            detail=(
                "Someone else changed this story while you were editing it. "
                "Reopen it to see their version."
            ),
        )
    if issue.status is WorkStatus.DONE and not was_done:
        store.record(project_id, user, f"{user['name']} finished {issue.title}", "success")
    if moved_to is not None:
        store.record(project_id, user, f"{user['name']} moved {issue.title} {moved_to}")
    if issue.assignee_id and issue.assignee_id != previous_owner:
        background_tasks.add_task(
            tell_assigned,
            project,
            UUID(user["id"]),
            store.get_sprint(issue.sprint_id).name if issue.sprint_id else "the backlog",
            {issue.assignee_id: [issue]},
        )
    return saved


@router.get("/issues/{issue_id}", response_model=Issue)
def get_issue_anywhere(issue_id: UUID, user: dict[str, str] = Depends(current_user)) -> Issue:
    """One story, found by its id alone -- which is all a link in an email or a
    notification carries, since it cannot know which project is open. Its
    project_id says where to take the reader. Not a member: not found."""
    issue = store.get_issue(issue_id)
    if not issue:
        raise HTTPException(status_code=404, detail="Issue not found")
    require_project_member(issue.project_id, user)
    return issue


def _project_issue(project_id: UUID, issue_id: UUID, user: dict[str, str]) -> Issue:
    require_project_member(project_id, user)
    issue = store.get_issue(issue_id)
    if not issue or issue.project_id != project_id:
        raise HTTPException(status_code=404, detail="Issue not found")
    return issue


def _current_project_issue(project_id: UUID, issue_id: UUID, actor: UUID) -> tuple[dict, Issue]:
    """Recheck membership and the story inside a write transaction."""
    fresh = store.get_user(actor)
    if not fresh:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return fresh, _project_issue(project_id, issue_id, fresh)


def _shown(comment: Comment) -> CommentView:
    member = store.get_member(comment.author_id) if comment.author_id else None
    return CommentView(
        **comment.model_dump(), author_name=member.name if member else "A former member"
    )


@router.get("/projects/{project_id}/issues/{issue_id}/comments", response_model=list[CommentView])
def list_issue_comments(
    project_id: UUID,
    issue_id: UUID,
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    after_created_at: str | None = Query(default=None, min_length=20, max_length=40),
    after_id: UUID | None = None,
    user: dict[str, str] = Depends(current_user),
) -> list[CommentView]:
    """A bounded chronological discussion page with cursor-based continuation.

    Read when the story is opened rather than with the workspace: every
    story's comments on every re-read is the cost the workspace just shed.
    """
    _project_issue(project_id, issue_id, user)
    if (after_id is None) != (after_created_at is None):
        raise HTTPException(422, detail="Both comment cursor fields are required")
    if after_id is not None and after_created_at is not None:
        try:
            cursor_at = datetime.fromisoformat(after_created_at.replace("Z", "+00:00"))
        except ValueError as exc:
            raise HTTPException(422, detail="Invalid comment cursor") from exc
        if cursor_at.tzinfo is None:
            raise HTTPException(422, detail="Comment cursor must include a timezone")
        comments, total, has_more = store.get_issue_comments_after_page(
            issue_id, after_created_at, after_id, limit
        )
        response.headers["X-Has-More"] = str(has_more).lower()
    else:
        comments, total = store.get_issue_comments_page(issue_id, offset, limit)
        response.headers["X-Has-More"] = str(offset + len(comments) < total).lower()
    response.headers["X-Total-Count"] = str(total)
    return [_shown(comment) for comment in comments]


@router.get("/projects/{project_id}/issues/{issue_id}/comment-draft")
def get_comment_draft(
    project_id: UUID, issue_id: UUID, user: dict[str, str] = Depends(current_user)
) -> dict | None:
    """This account's private composer state, if it is still recoverable."""
    _project_issue(project_id, issue_id, user)
    actor = UUID(user["id"])
    draft_id = uuid5(NAMESPACE_URL, f"arc:comment-draft:{actor}:{project_id}:{issue_id}")
    rows = store.workspace_records("comment_drafts", id=draft_id)
    if not rows:
        return None
    row = rows[0]
    if not row.draft.get("pending") and row.updated_at < datetime.now(UTC) - timedelta(days=7):
        store.delete_where("comment_drafts", id=draft_id)
        return None
    return row.draft


@router.put("/projects/{project_id}/issues/{issue_id}/comment-draft")
def save_comment_draft(
    project_id: UUID,
    issue_id: UUID,
    payload: CommentDraftSave,
    user: dict[str, str] = Depends(current_user),
) -> dict:
    """Save a draft without ever posting it; pending operations cannot be rebased."""
    actor = UUID(user["id"])
    draft_id = uuid5(NAMESPACE_URL, f"arc:comment-draft:{actor}:{project_id}:{issue_id}")
    draft = payload.model_dump(mode="json", by_alias=True, exclude={"settled_operation"})

    def apply():
        _current_project_issue(project_id, issue_id, actor)
        if payload.pending and (posted := store.get_comment(payload.pending.id)):
            if posted.issue_id == issue_id and posted.author_id == actor:
                raise HTTPException(409, "This comment operation is already posted")
        previous = store.workspace_records("comment_drafts", id=draft_id)
        if previous and previous[0].draft.get("updatedAt", 0) > payload.updated_at:
            raise HTTPException(409, "Comment draft changed on another device")
        if previous and (old := previous[0].draft.get("pending")):
            same = old == draft.get("pending")
            settled = old.get("id") == str(payload.settled_operation or "")
            if not same and not settled:
                raise HTTPException(409, "An unconfirmed comment operation must be settled first")
        store.save_workspace_record(
            "comment_drafts",
            CommentDraftRecord(
                id=draft_id,
                user_id=actor,
                project_id=project_id,
                issue_id=issue_id,
                revision=payload.revision,
                draft=draft,
            ),
        )
        return draft

    return store.atomic(apply)


@router.delete("/projects/{project_id}/issues/{issue_id}/comment-draft", status_code=204)
def delete_comment_draft(
    project_id: UUID,
    issue_id: UUID,
    revision: str = Query(min_length=1, max_length=200),
    user: dict[str, str] = Depends(current_user),
) -> Response:
    actor = UUID(user["id"])
    draft_id = uuid5(NAMESPACE_URL, f"arc:comment-draft:{actor}:{project_id}:{issue_id}")

    def apply():
        _current_project_issue(project_id, issue_id, actor)
        rows = store.workspace_records("comment_drafts", id=draft_id)
        if rows and rows[0].revision != revision:
            raise HTTPException(409, "Comment draft changed on another device")
        store.delete_where("comment_drafts", id=draft_id)

    store.atomic(apply)
    return Response(status_code=204)


@router.post(
    "/projects/{project_id}/issues/{issue_id}/comments",
    response_model=CommentView,
    status_code=201,
)
def add_issue_comment(
    project_id: UUID,
    issue_id: UUID,
    payload: CommentPost,
    background_tasks: BackgroundTasks,
    user: dict[str, str] = Depends(current_user),
) -> CommentView:
    """Say something on a story. Allowed on a closed sprint's too: talking about
    how a story went does not change what was delivered."""
    _project_issue(project_id, issue_id, user)
    actor = UUID(user["id"])
    comment_id = payload.operation_id or uuid4()

    def attempt():
        fresh, current_issue = _current_project_issue(project_id, issue_id, actor)
        current_project = store.get_project(project_id)
        existing = store.get_comment(comment_id)
        if existing:
            if (
                existing.project_id != project_id
                or existing.issue_id != issue_id
                or existing.author_id != actor
                or existing.text != payload.text
            ):
                raise HTTPException(
                    status_code=409,
                    detail="This comment operation was already used for different content",
                )
            return existing, False, fresh, current_issue, current_project
        return (
            store.add_comment(
                Comment(
                    id=comment_id,
                    project_id=project_id,
                    issue_id=issue_id,
                    author_id=actor,
                    text=payload.text,
                    mentions=mentioned(payload.text, store.get_project_members(current_project)),
                )
            ),
            True,
            fresh,
            current_issue,
            current_project,
        )

    comment, created, fresh, current_issue, current_project = store.atomic(attempt)
    if created:
        if current_project:
            store.record(project_id, fresh, f"{fresh['name']} commented on {current_issue.title}")
            background_tasks.add_task(tell_comment, current_project, current_issue, comment)
    return _shown(comment)


@router.delete("/projects/{project_id}/issues/{issue_id}/comments/{comment_id}", status_code=204)
def delete_issue_comment(
    project_id: UUID,
    issue_id: UUID,
    comment_id: UUID,
    user: dict[str, str] = Depends(current_user),
) -> None:
    """Only whoever wrote a comment can take it back -- not a lead either, the
    same rule as the journal, so nobody's words are removed on their behalf."""
    actor = UUID(user["id"])

    def apply():
        _current_project_issue(project_id, issue_id, actor)
        comment = store.get_comment(comment_id)
        if not comment or comment.issue_id != issue_id:
            raise HTTPException(status_code=404, detail="Comment not found")
        if comment.author_id != actor:
            raise HTTPException(
                status_code=403, detail="Only whoever wrote a comment can remove it"
            )
        store.delete_comment(comment_id)

    store.atomic(apply)


@router.post("/projects/{project_id}/sprints/{sprint_id}/plan", response_model=AssignmentPlan)
def plan_project_sprint(
    project_id: UUID,
    sprint_id: UUID,
    rebalance: bool = False,
    headroom: float = Query(default=DEFAULT_HEADROOM, ge=0, le=0.5),
    include_backlog: bool = False,
    user: dict[str, str] = Depends(current_user),
) -> AssignmentPlan:
    """Propose an owner and an estimate for every unassigned story in the sprint.

    A preview: nothing is written. Work already assigned counts against its
    owner's capacity first, so re-planning after a partial assignment fills the
    gaps rather than starting over. Apply it with the endpoint below.

    `headroom` is the share of everyone's hours to leave free for the week going
    wrong. Pass 0 to pack the sprint to the last hour.

    `include_backlog` pulls unscheduled stories in as candidates, which is how a
    sprint gets filled from collected work rather than by typing it in twice.
    Applying the plan is what actually moves them.
    """
    project, sprint = require_open_project_sprint(project_id, sprint_id, user)
    ratelimit.ai_budget(user["id"])
    require_delivery_lead(project, user)
    members = store.get_project_members(project)
    holidays = store.get_project_holidays(project)
    logs = store.get_project_work_logs(project)
    issues = store.get_project_issues(project)
    today = project_today(project)
    revision = planning_revision(project, sprint, members, holidays, issues, logs, today)
    plan = build_plan(
        sprint=sprint,
        members=members,
        holidays=holidays,
        work_logs=logs,
        issues=[
            issue
            for issue in issues
            if issue.sprint_id == sprint_id or (include_backlog and issue.sprint_id is None)
        ],
        today=today,
        rebalance=rebalance,
        headroom=headroom,
        memories=store.get_project_memories(project_id),
        journal=store.get_project_work_entries(
            project_id, project_today(project) - timedelta(days=90), project_today(project)
        ),
        finished=issues,
    )
    fresh_user = store.get_user(UUID(user["id"]))
    if not fresh_user or fresh_user.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    fresh_project = require_project_member(project_id, fresh_user)
    require_delivery_lead(fresh_project, fresh_user)
    plan.revision = revision
    return plan


@router.post("/projects/{project_id}/sprints/{sprint_id}/plan/apply", response_model=list[Issue])
def apply_project_sprint_plan(
    project_id: UUID,
    sprint_id: UUID,
    payload: PlanApproval | list[PlanApply],
    background_tasks: BackgroundTasks,
    user: dict[str, str] = Depends(current_user),
) -> list[Issue]:
    operation_id = payload.operation_id if isinstance(payload, PlanApproval) else None
    operation_id = operation_id or uuid4()
    body = (
        payload.model_dump(mode="json", exclude={"operation_id"})
        if isinstance(payload, PlanApproval)
        else [row.model_dump(mode="json") for row in payload]
    )
    request_hash = fingerprint(f"plan:{sprint_id}", body)

    def attempt():
        require_project_member(project_id, user)
        previous = replay(operation_id, project_id, user, "plan", request_hash)
        if previous is not None:
            return previous, []
        pending = BackgroundTasks()
        saved = _apply_project_sprint_plan(
            project_id, sprint_id, payload, pending, user, operation_id=operation_id
        )
        store.save_mutation(
            MutationReceipt(
                id=operation_id,
                project_id=project_id,
                actor_id=UUID(user["id"]),
                kind="plan",
                fingerprint=request_hash,
                issues=saved,
            )
        )
        return saved, pending.tasks

    saved, tasks = store.atomic(attempt)
    background_tasks.tasks.extend(tasks)
    return saved


def _apply_project_sprint_plan(
    project_id: UUID,
    sprint_id: UUID,
    payload: PlanApproval | list[PlanApply],
    background_tasks: BackgroundTasks,
    user: dict[str, str],
    operation_id: UUID | None = None,
) -> list[Issue]:
    """Write an approved plan onto the issues.

    Takes what the lead accepted rather than re-running the planner, so edits
    made while reviewing are what get saved.
    """
    project, sprint = require_open_project_sprint(project_id, sprint_id, user)
    require_delivery_lead(project, user)
    people = store.get_project_members(project)
    holidays = store.get_project_holidays(project)
    logs = store.get_project_work_logs(project)
    all_issues = store.get_project_issues(project)
    if isinstance(payload, PlanApproval):
        revision = planning_revision(
            project,
            sprint,
            people,
            holidays,
            all_issues,
            logs,
            project_today(project),
        )
        if payload.revision != revision:
            raise HTTPException(
                status_code=409,
                detail=(
                    "This plan is out of date. Stories, dates, or team availability changed. "
                    "Re-plan before assigning work."
                ),
            )
        rows = payload.assignments
        suggestions = {suggestion.issue_id: suggestion for suggestion in payload.suggestions}
        allow_over_capacity = payload.allow_over_capacity
    else:
        # Existing API clients may submit the original list shape. They still
        # receive validation and capacity checks, but should adopt revisions.
        rows = payload
        suggestions = {}
        allow_over_capacity = False
    if not rows or len({row.issue_id for row in rows}) != len(rows):
        raise HTTPException(status_code=400, detail="Include each story exactly once in a plan")
    members = set(project.member_ids)
    issues = {issue.id: issue for issue in all_issues if issue.sprint_id in (sprint_id, None)}
    for row in rows:
        if row.issue_id not in issues:
            raise HTTPException(
                status_code=404,
                detail=f"Issue {row.issue_id} is not in this sprint or the backlog",
            )
        if row.assignee_id is not None and row.assignee_id not in members:
            raise HTTPException(status_code=400, detail="Assignee is not part of the project")
        issue = issues[row.issue_id]
        if issue.status is WorkStatus.DONE:
            raise HTTPException(
                status_code=409,
                detail="Completed stories cannot be changed by a plan",
            )
        if row.expected_version is not None and row.expected_version != issue.version:
            raise HTTPException(
                status_code=409,
                detail="A story in this plan changed. Re-plan before assigning work.",
            )
    check_plan_capacity(sprint, people, holidays, all_issues, logs, rows, allow_over_capacity)
    saved = []
    names = {member.id: member.name for member in store.get_project_members(project)}
    moved, cleared = [], 0
    newly_theirs: dict[UUID, list[Issue]] = {}
    for row in rows:
        issue = issues[row.issue_id].model_copy(deep=True)
        if row.assignee_id and row.assignee_id != issue.assignee_id:
            newly_theirs.setdefault(row.assignee_id, []).append(issue)
        if issue.assignee_id and issue.assignee_id != row.assignee_id:
            if row.assignee_id is None:
                cleared += 1
            else:
                moved.append(
                    f"{issue.title} from {names.get(issue.assignee_id, 'a former member')} "
                    f"to {names.get(row.assignee_id)}"
                )
        issue.assignee_id = row.assignee_id
        if row.story_points is not None:
            issue.story_points = row.story_points
        if row.assignee_id is not None:
            # Pulls a backlog story into the sprint. A cleared owner is a story
            # the plan had no room for, so it stays wherever it already was.
            issue.sprint_id = sprint.id
        updated = store.compare_and_save_issue(issue, issues[row.issue_id].version)
        if updated is None:
            raise HTTPException(
                status_code=409,
                detail=(
                    "A story changed while this plan was being assigned. "
                    "No assignments were saved. Refresh and re-plan to review current work."
                ),
            )
        saved.append(updated)
    store.record(
        project_id,
        user,
        f"{user['name']} assigned {len(saved)} {'story' if len(saved) == 1 else 'stories'} "
        f"in {sprint.name}",
        "success",
    )
    if operation_id:
        queue_assignments(project, UUID(user["id"]), sprint.name, newly_theirs, operation_id)
        background_tasks.add_task(drain_outbox)
    else:
        background_tasks.add_task(
            tell_assigned, project, UUID(user["id"]), sprint.name, newly_theirs
        )
    # Work changing hands is what someone asks about later ("why is Grace on
    # checkout?"). First-time assignment is not: nothing moved.
    if moved or cleared:
        shown = "; ".join(moved[:2]) + (f"; and {len(moved) - 2} more" if len(moved) > 2 else "")
        store.add_memories(
            [
                event(
                    project_id,
                    f"{user['name']} replanned {sprint.name}"
                    + (f", moving {shown}" if moved else "")
                    + (
                        f"{' and' if moved else ','} leaving {cleared} "
                        f"{'story' if cleared == 1 else 'stories'} unassigned for lack of room"
                        if cleared
                        else ""
                    )
                    + ".",
                )
            ]
        )
    if suggestions:
        accepted = owner_changed = estimate_changed = rejected = 0
        for row in rows:
            suggestion = suggestions.get(row.issue_id)
            if not suggestion:
                continue
            if row.assignee_id is None:
                rejected += 1
                continue
            same_owner = row.assignee_id == suggestion.assignee_id
            same_points = row.story_points in (None, suggestion.story_points)
            if same_owner and same_points:
                accepted += 1
            else:
                owner_changed += int(not same_owner)
                estimate_changed += int(not same_points)
        store.add_memories(
            [
                event(
                    project_id,
                    f"Planner review for {sprint.name}: {accepted} accepted unchanged, "
                    f"{owner_changed} owner changes, {estimate_changed} estimate changes, "
                    f"and {rejected} rejected suggestions.",
                    plan_feedback=PlanFeedbackCounts(
                        sprint_name=sprint.name,
                        sprint_id=sprint.id,
                        accepted_unchanged=accepted,
                        owner_changes=owner_changed,
                        estimate_changes=estimate_changed,
                        rejected=rejected,
                        items=[
                            PlanFeedbackItem(
                                issue_id=row.issue_id,
                                suggested_owner_id=suggestions[row.issue_id].assignee_id,
                                suggested_points=suggestions[row.issue_id].story_points,
                                confidence=suggestions[row.issue_id].confidence,
                                applied_owner_id=row.assignee_id,
                                applied_points=(
                                    row.story_points
                                    if row.story_points is not None
                                    else issues[row.issue_id].story_points
                                ),
                            )
                            for row in rows
                            if row.issue_id in suggestions
                        ],
                    ),
                )
            ]
        )
    return saved


@router.patch("/projects/{project_id}/members/{member_id}", response_model=Member)
def update_project_member(
    project_id: UUID,
    member_id: UUID,
    payload: MemberUpdate,
    user: dict[str, str] = Depends(current_user),
) -> Member:
    """Set a teammate's daily hours and skills, which is what the planner reads;
    their title; and, for yourself, your photo."""
    project = require_project_member(project_id, user)
    member = store.get_member(member_id)
    if not member or member_id not in project.member_ids:
        raise HTTPException(status_code=404, detail="Member not found")
    changes = payload.model_dump(exclude_unset=True)

    def authorize(current_project, actor):
        yourself = str(member_id) == actor["id"]
        if "avatar" in changes and not yourself:
            raise HTTPException(403, "Only they can change their photo")
        if not (yourself or is_lead(current_project, actor)):
            raise HTTPException(403, "Only they or a project lead can change their profile")

    authorize(project, user)
    if "avatar" in changes:
        validate_avatar(changes["avatar"])

    def apply():
        # Decoding/waiting can outlive membership, leadership or an account.
        fresh = store.get_user(UUID(user["id"]))
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(401, "Invalid or expired token")
        current_project = require_project_member(project_id, fresh)
        current = store.get_member(member_id)
        if not current or member_id not in current_project.member_ids:
            raise HTTPException(404, "Member not found")
        authorize(current_project, fresh)
        # Merge into the fresh record without mutating a live in-memory object.
        return store.add_member(current.model_copy(update=changes))

    return store.atomic(apply)


@router.get("/projects/{project_id}/sprints/{sprint_id}", response_model=Sprint)
def get_project_sprint(
    project_id: UUID,
    sprint_id: UUID,
    response: Response,
    user: dict[str, str] = Depends(current_user),
) -> Sprint:
    response.headers["Cache-Control"] = "no-store"
    return require_project_sprint(project_id, sprint_id, user)[1]


@router.patch("/projects/{project_id}/sprints/{sprint_id}", response_model=Sprint)
@atomic_write(lambda: store)
def update_project_sprint(
    project_id: UUID,
    sprint_id: UUID,
    payload: SprintUpdate,
    user: dict[str, str] = Depends(current_user),
) -> Sprint:
    """Correct a sprint's dates, goal or commitment."""
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    require_delivery_lead(project, user)
    if sprint.closed_at:
        raise HTTPException(status_code=409, detail="This sprint is closed")
    if payload.expected_version is not None and payload.expected_version != sprint.version:
        raise HTTPException(409, "This sprint changed. Review the latest version before saving.")
    changes = payload.model_dump(exclude_unset=True, exclude={"expected_version"})
    # Validate the whole shape rather than each field, so moving one date past
    # the other is caught however the two arrive.
    candidate = sprint.model_copy(update=changes)
    try:
        SprintCreate.model_validate(candidate.model_dump())
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if changes:
        candidate.version = sprint.version + 1
    return store.save_sprint(candidate)


@router.post("/projects/{project_id}/sprints/{sprint_id}/close", response_model=SprintCloseReport)
def close_project_sprint(
    project_id: UUID,
    sprint_id: UUID,
    payload: SprintClose,
    user: dict[str, str] = Depends(current_user),
) -> SprintCloseReport:
    previous = _replayed_sprint_close(project_id, sprint_id, payload, user)
    if previous is not None:
        return previous
    # Timer settlement intentionally survives a later failure: it freezes the
    # time at the attempted close, so waiting to retry is not billed as work.
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    require_delivery_lead(project, user)
    if sprint.closed_at:
        raise HTTPException(409, "This sprint is already closed")
    if payload.carry_over_to:
        if payload.carry_over_to == sprint_id:
            raise HTTPException(400, "A sprint cannot carry into itself")
        target = store.get_sprint(payload.carry_over_to)
        if not target or target.project_id != project_id:
            raise HTTPException(404, "Target sprint not found")
        if target.closed_at:
            raise HTTPException(400, "Cannot carry work into a closed sprint")
    settle_issue_timers(project_id, [issue.id for issue in store.get_sprint_issues(sprint_id)])
    return _close_project_sprint(project_id, sprint_id, payload, user)


def _sprint_close_receipt(project_id, sprint_id, payload, user):
    if not payload.operation_id:
        return None
    digest = fingerprint(
        f"sprint_close:{sprint_id}", payload.model_dump(mode="json", exclude={"operation_id"})
    )
    return replay_receipt(payload.operation_id, project_id, user, "sprint_close", digest)


@atomic_write(lambda: store)
def _replayed_sprint_close(project_id, sprint_id, payload, user):
    project = require_project_member(project_id, user)
    require_delivery_lead(project, user)
    previous = _sprint_close_receipt(project_id, sprint_id, payload, user)
    return previous.sprint_close if previous is not None else None


@atomic_write(lambda: store)
def _close_project_sprint(project_id, sprint_id, payload, user):
    """End a sprint and move whatever did not finish.

    The point of closing is that unfinished work does not silently vanish into
    a sprint nobody looks at again: it is either carried into the next one or
    reported as left behind.
    """
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    require_delivery_lead(project, user)
    previous = _sprint_close_receipt(project_id, sprint_id, payload, user)
    if previous is not None:
        return previous.sprint_close
    if sprint.closed_at:
        raise HTTPException(status_code=409, detail="This sprint is already closed")
    require_delivery_lead(project, user)

    target = None
    if payload.carry_over_to:
        if payload.carry_over_to == sprint_id:
            raise HTTPException(status_code=400, detail="A sprint cannot carry into itself")
        target = store.get_sprint(payload.carry_over_to)
        if not target or target.project_id != project_id:
            raise HTTPException(status_code=404, detail="Target sprint not found")
        if target.closed_at:
            raise HTTPException(status_code=400, detail="Cannot carry work into a closed sprint")

    issues = store.get_sprint_issues(sprint_id)
    unfinished = [issue for issue in issues if issue.status is not WorkStatus.DONE]
    # Include completed stories too: their timers may still be running. Save
    # all accrued time while the original sprint is open, before carry-over.
    settle_issue_timers(project_id, [issue.id for issue in issues])
    closing_members = _summarise(project, sprint).members
    for issue in unfinished:
        # Either into the next sprint or back to the backlog. Leaving it inside
        # a closed sprint would hide it from everyone.
        issue.sprint_id = target.id if target else None
        store.save_issue(issue)

    sprint.closed_capacity = [
        SprintCapacitySnapshot(
            member_id=row.member_id,
            working_days=row.working_days,
            holiday_days=row.holiday_days,
            available_hours=row.available_hours,
            meeting_hours=row.meeting_hours,
            focus_hours=row.focus_hours,
        )
        for row in closing_members
    ]
    sprint.carried_issue_ids = [issue.id for issue in unfinished]
    sprint.closed_at = datetime.now(UTC)
    sprint.version += 1
    store.save_sprint(sprint)
    store.record(project_id, user, f"{user['name']} closed {sprint.name}", "success")
    report = SprintCloseReport(
        sprint=sprint,
        delivered_story_points=sum(
            issue.story_points for issue in issues if issue.status is WorkStatus.DONE
        ),
        carried_story_points=sum(issue.story_points for issue in unfinished),
        carried_titles=[issue.title for issue in unfinished],
        carried_to=target.name if target else "the backlog",
    )
    latest_feedback = {}
    for memory in sorted(store.get_project_memories(project_id), key=lambda row: row.created_at):
        if not memory.plan_feedback or memory.plan_feedback.sprint_id != sprint.id:
            continue
        for item in memory.plan_feedback.items:
            # A later reviewed plan supersedes an earlier recommendation for
            # the same story. Rejected suggestions have no applied outcome.
            if item.applied_owner_id is not None:
                latest_feedback[item.issue_id] = item
    issue_by_id = {issue.id: issue for issue in issues}
    tracked = [item for item in latest_feedback.values() if item.issue_id in issue_by_id]
    tracked_completed = sum(
        issue_by_id[item.issue_id].status is WorkStatus.DONE for item in tracked
    )
    tracked_carried = len(tracked) - tracked_completed
    # So "how did the launch sprint go?" has an answer months later.
    carried = len(unfinished)
    store.add_memories(
        [
            event(
                project_id,
                f"{sprint.name}{f' ({sprint.goal})' if sprint.goal else ''} "
                "closed having delivered "
                f"{report.delivered_story_points} of "
                f"{sprint.committed_story_points} committed points"
                + (
                    f"; {carried} unfinished {'story' if carried == 1 else 'stories'} "
                    f"({report.carried_story_points} points) went to {report.carried_to}."
                    if carried
                    else "."
                ),
            )
        ]
        + (
            [
                event(
                    project_id,
                    f"Planner outcome for {sprint.name}: "
                    f"{tracked_completed} "
                    f"of {len(tracked)} reviewed suggestions completed; "
                    f"{tracked_carried} carried over.",
                    plan_outcome=PlanOutcomeCounts(
                        sprint_name=sprint.name,
                        sprint_id=sprint.id,
                        reviewed_suggestions=len(tracked),
                        completed=tracked_completed,
                        carried_over=tracked_carried,
                        reassigned_after_review=sum(
                            issue_by_id[item.issue_id].assignee_id != item.applied_owner_id
                            for item in tracked
                        ),
                        estimate_changed_after_review=sum(
                            issue_by_id[item.issue_id].story_points != item.applied_points
                            for item in tracked
                        ),
                    ),
                )
            ]
            if tracked
            else []
        )
    )
    if payload.operation_id:
        digest = fingerprint(
            f"sprint_close:{sprint_id}", payload.model_dump(mode="json", exclude={"operation_id"})
        )
        store.save_mutation(
            MutationReceipt(
                id=payload.operation_id,
                project_id=project_id,
                actor_id=UUID(user["id"]),
                kind="sprint_close",
                fingerprint=digest,
                sprint_close=report,
            )
        )
    return report


def _forget_blocker(project_id: UUID, issue_id: UUID) -> None:
    """Drop a deleted story from whatever was waiting on it.

    A dangling id already does not block -- nothing can wait on a story that is
    gone -- but leaving it behind rots the data and shows as a blocker the UI
    cannot name.
    """
    project = store.get_project(project_id)
    for other in store.get_project_issues(project):
        if issue_id in other.blocked_by:
            other.blocked_by = [b for b in other.blocked_by if b != issue_id]
            store.save_issue(other)


@router.delete("/projects/{project_id}/issues/{issue_id}", status_code=204)
def delete_project_issue(
    project_id: UUID, issue_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    actor = UUID(user["id"])

    def apply():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        require_project_member(project_id, fresh)
        issue = store.get_issue(issue_id)
        if not issue or issue.project_id != project_id:
            raise HTTPException(status_code=404, detail="Issue not found")
        if issue.split_into:
            raise HTTPException(status_code=409, detail="Split originals are kept as history")
        if issue.sprint_id:
            _, sprint = require_project_sprint(project_id, issue.sprint_id, fresh)
            if sprint.closed_at:
                raise HTTPException(status_code=409, detail="This sprint is closed")
        settle_issue_timers(project_id, [issue.id])
        _forget_blocker(project_id, issue_id)
        store.delete_where("comments", issue_id=issue_id)
        store.delete_issue(issue_id)

    store.atomic(apply)


@router.delete("/projects/{project_id}/sprints/{sprint_id}", status_code=204)
@atomic_write(lambda: store)
def delete_project_sprint(
    project_id: UUID, sprint_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    """Discard a sprint that was created by mistake.

    Refuses while it still holds work, rather than deleting stories as a side
    effect. Move or delete them first, or close the sprint to keep it as
    history.
    """
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    require_delivery_lead(project, user)
    if sprint.closed_at:
        raise HTTPException(
            status_code=409, detail="Closed sprints are history and cannot be deleted"
        )
    issues = [
        issue
        for issue in store.get_project_issues_by_id(project_id)
        if issue.sprint_id == sprint_id
    ]
    if any(issue.split_into for issue in issues):
        raise HTTPException(
            status_code=409,
            detail=(
                "This sprint contains retained split history. Close it to preserve that record."
            ),
        )
    if issues:
        raise HTTPException(
            status_code=409,
            detail=f"This sprint still holds {len(issues)} stories. Move or delete them first.",
        )
    store.delete_sprint(sprint_id)


@router.delete("/projects/{project_id}/members/{member_id}", status_code=204)
def remove_project_member(
    project_id: UUID, member_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    """Take someone off the project.

    Their finished work and their name on it stay: removing a person should not
    rewrite what the team delivered. Open stories are unassigned so they show up
    as needing an owner rather than pointing at somebody who has left.
    """
    project = store.get_project(project_id)
    user_id = UUID(user["id"])
    if not project or project.owner_id != user_id:
        raise HTTPException(status_code=404, detail="Project not found")
    if member_id == project.owner_id:
        raise HTTPException(status_code=400, detail="The project owner cannot be removed")
    if member_id not in project.member_ids:
        raise HTTPException(status_code=404, detail="Member not found")

    for issue in store.get_project_issues(project):
        if issue.assignee_id == member_id and issue.status is not WorkStatus.DONE:
            issue.assignee_id = None
            store.save_issue(issue)
    project.member_ids.remove(member_id)
    project.lead_ids = [lead for lead in project.lead_ids if lead != member_id]
    project.manager_ids = [manager for manager in project.manager_ids if manager != member_id]
    project.reporting_lines = {
        person: manager
        for person, manager in project.reporting_lines.items()
        if person != str(member_id) and manager != member_id
    }
    store.save_project(project)
    # Their news from a project they can no longer open would only lead to 404s.
    store.delete_where("notifications", user_id=member_id, project_id=project_id)


@router.get("/projects/{project_id}/sprints/{sprint_id}/standup", response_model=SprintStandup)
def get_project_sprint_standup(
    project_id: UUID,
    sprint_id: UUID,
    since: date | None = None,
    day: date | None = None,
    user: dict[str, str] = Depends(current_user),
) -> SprintStandup:
    """Where everyone is, without anyone having to type an update.

    Defaults to the previous working day, so a Monday reaches back over the
    weekend rather than reporting an empty morning. `day` reads an earlier
    morning of the sprint: what was finished and written up by then. What is in
    flight is how the board stands now, since the board keeps no history of it.
    """
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    today = project_today(project)
    if day is not None:
        if day > today:
            raise HTTPException(status_code=400, detail="That morning has not come yet")
        if day < sprint.start_date:
            raise HTTPException(status_code=400, detail="That is before the sprint started")
        today = day
    return build_standup(
        sprint=sprint,
        members=store.get_project_members(project),
        issues=store.get_sprint_issues(sprint_id),
        work_logs=store.get_sprint_work_logs(sprint),
        project_issues=store.get_project_issues(project),
        today=today,
        since=since,
        journal=store.get_project_work_entries(
            project_id, since or sprint.start_date, today + timedelta(days=1)
        ),
    )


@router.get("/projects/{project_id}/forecast", response_model=Forecast)
def get_project_forecast(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> Forecast:
    """How long the outstanding work is likely to take, from finished sprints.

    Built from what the team delivered rather than what it committed to, and it
    declines to answer when there is not enough history to be honest about.
    """
    project = require_project_member(project_id, user)
    sprints = store.get_project_sprints(project_id)
    finished = [sprint for sprint in sprints if sprint.closed_at]
    # How long a sprint runs here, so the answer can be a date rather than a
    # count. Taken from the team's own sprints, not assumed to be a fortnight.
    lengths = [(sprint.end_date - sprint.start_date).days + 1 for sprint in (finished or sprints)]
    return build_forecast(
        sprints,
        store.get_project_issues(project),
        project_today(project),
        horizon_days=round(sum(lengths) / len(lengths)) if lengths else 14,
    )
