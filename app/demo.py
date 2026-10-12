"""A filled-in workspace, so a new person sees what the product does before typing anything.

Everything is dated relative to today: a sprint running now, three closed ones
behind it for the forecast, leave coming up, and a few weeks of journals. The
teammates are members without accounts, so nothing is ever emailed to them.
"""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from .models import (
    Epic,
    Holiday,
    Issue,
    IssueType,
    Member,
    Memory,
    MemoryKind,
    Priority,
    Project,
    Sprint,
    WorkEntry,
    WorkLog,
    WorkStatus,
)
from .store import store

TEAMMATES = [
    ("Priya Nair", "Postgres, payments, API design", "Backend Lead"),
    ("Marcus Chen", "React, design systems, accessibility", "Frontend Engineer"),
    ("Sofia Alvarez", "iOS, Swift, mobile release", "Mobile Engineer"),
]

# (title, points, status, owner index or None, days before today it finished --
# or, for work in progress, days before today it was started)
CURRENT = [
    ("Refund webhooks", 5, WorkStatus.DONE, 1, 3),
    ("Checkout accessibility pass", 3, WorkStatus.DONE, 2, 1),
    # Carried over and still running: what the board's "running long" is for.
    ("Payment intents on iOS", 8, WorkStatus.IN_PROGRESS, 3, 18),
    ("Billing provider migration", 8, WorkStatus.IN_PROGRESS, 1, 2),
    ("Receipt emails", 3, WorkStatus.TODO, 0, None),
    ("Dispute handling", 5, WorkStatus.TODO, None, None),
]

# Where the board shows a story beyond its state's first column, and how much
# rides on the ones that are not of middling priority.
COLUMNS = {"Billing provider migration": "review"}
PRIORITIES = {
    "Payment intents on iOS": Priority.HIGH,
    "Dispute handling": Priority.HIGH,
    "Checkout accessibility pass": Priority.LOW,
}

# Which epic (by name) and labels each current story carries.
TAGS = {
    "Refund webhooks": ("Payments", ["api"]),
    "Checkout accessibility pass": ("Accessible checkout", ["web", "a11y"]),
    "Payment intents on iOS": ("Payments", ["ios"]),
    "Billing provider migration": ("Payments", ["api"]),
    "Receipt emails": (None, ["email"]),
    "Dispute handling": ("Payments", []),
}

JOURNAL = {
    0: [
        "Reviewed the refund webhook PR",
        "Planned the sprint with the team",
        "Unblocked Sofia on payment intents",
    ],
    1: [
        "Wrote the billing migration plan",
        "Fixed a double charge on partial refunds",
        "Paired with Marcus on checkout errors",
    ],
    2: [
        "Audited checkout with a screen reader",
        "Rebuilt the address form",
        "Documented the colour tokens",
    ],
    3: [
        "Spiked Apple Pay on the new API",
        "Fixed the flaky login UI test",
        "Onboarded to the billing codebase",
    ],
}

# (number, goal, points delivered) for the sprints already closed.
HISTORY = ((1, "Checkout v2", 24), (2, "Search", 29), (3, "Billing groundwork", 21))

KNOWLEDGE = [
    (MemoryKind.DECISION, "No production releases on Fridays after the August outage.", None),
    (MemoryKind.FACT, "Only Priya can rotate the payment provider's API keys.", 1),
    (MemoryKind.PREFERENCE, "Wants to move towards web accessibility work.", 2),
    (
        MemoryKind.EVENT,
        "The billing migration slipped a sprint when the provider changed its auth scheme.",
        None,
    ),
]


def create_demo(owner: dict[str, str], today: date) -> Project:
    owner_id = UUID(owner["id"])
    key = next(
        candidate
        for candidate in (f"DEMO{n or ''}" for n in range(100))
        if not store.find_project_by_key(owner_id, candidate)
    )
    # Their own record as it stands: their hours, skills, title and photo are
    # theirs in every project, and opening a demo is no reason to reset them.
    if not store.get_member(owner_id):
        store.add_member(Member(id=owner_id, name=owner["name"], email=owner["email"]))
    team = [owner_id]
    for name, skills, title in TEAMMATES:
        member = Member(
            name=name,
            email=f"demo+{name.split()[0].lower()}@example.com",
            skills=skills,
            title=title,
        )
        store.add_member(member)
        team.append(member.id)
    project = store.add_project(
        Project(name="Northstar Studio", key=key, owner_id=owner_id, member_ids=team)
    )

    monday = today - timedelta(days=today.weekday())
    current = _sprint(project, "Sprint 04", monday, "Payments launch", 32)
    history = [
        (_sprint(project, f"Sprint 0{n}", monday - timedelta(weeks=2 * (4 - n)), goal, 30), done)
        for n, goal, done in HISTORY
    ]
    for sprint, delivered in history:
        sprint.closed_at = datetime.combine(sprint.end_date, datetime.min.time(), tzinfo=UTC)
        store.save_sprint(sprint)
        for points, who in ((delivered // 2, 1), (delivered - delivered // 2, 2)):
            _issue(
                project,
                sprint,
                f"{sprint.goal} work",
                points,
                WorkStatus.DONE,
                team[who],
                sprint.end_date - timedelta(days=1),
            )
            store.add_work_log(
                WorkLog(
                    sprint_id=sprint.id,
                    member_id=team[who],
                    title=f"{sprint.goal} work",
                    hours_worked=points * 5,
                )
            )

    epics = {
        name: store.save_epic(Epic(project_id=project.id, name=name))
        for name in ("Payments", "Accessible checkout")
    }
    for title, points, status, whose, days_ago in CURRENT:
        when = today - timedelta(days=days_ago) if days_ago is not None else None
        story = _issue(
            project,
            current,
            title,
            points,
            status,
            team[whose] if whose is not None else None,
            when if status is WorkStatus.DONE else None,
        )
        if status is WorkStatus.IN_PROGRESS:
            story.started_on = when
        epic, story.labels = TAGS[title]
        story.column = COLUMNS.get(title)
        story.priority = PRIORITIES.get(title, Priority.MEDIUM)
        story.epic_id = epics[epic].id if epic else None
        store.save_issue(story)
    store.add_work_log(
        WorkLog(sprint_id=current.id, member_id=team[1], title="Refund webhooks", hours_worked=22)
    )

    store.add_holiday(
        Holiday(
            project_id=project.id,
            member_id=team[2],
            start_date=today + timedelta(days=2),
            end_date=today + timedelta(days=4),
            reason="Family visit",
        )
    )

    day, written = today - timedelta(days=1), 0
    while written < 12:
        if day.weekday() < 5:
            for index, member_id in enumerate(team):
                lines = JOURNAL[index]
                store.add_work_entries(
                    [
                        WorkEntry(
                            project_id=project.id,
                            member_id=member_id,
                            day=day,
                            text=lines[(written + index) % len(lines)],
                        )
                    ]
                )
            written += 1
        day -= timedelta(days=1)

    store.add_memories(
        [
            Memory(
                project_id=project.id,
                kind=kind,
                summary=summary,
                member_id=team[about] if about is not None else None,
            )
            for kind, summary, about in KNOWLEDGE
        ]
    )
    store.record(project.id, owner, f"{owner['name']} opened a demo workspace", "success")
    return project


def _sprint(project: Project, name: str, start: date, goal: str, points: int) -> Sprint:
    return store.add_sprint(
        Sprint(
            project_id=project.id,
            name=name,
            goal=goal,
            start_date=start,
            end_date=start + timedelta(days=11),
            committed_story_points=points,
        )
    )


def _issue(project, sprint, title, points, status, owner, done_on) -> Issue:
    return store.add_issue(
        Issue(
            project_id=project.id,
            sprint_id=sprint.id,
            title=title,
            story_points=points,
            status=status,
            assignee_id=owner,
            issue_type=IssueType.STORY,
            completed_on=done_on,
        )
    )
