"""Reading a Jira or Trello CSV export into stories.

Every team arriving from another tool has one of these, and retyping a backlog
is how an evaluation ends. Columns are matched by the names those tools export,
in any order and any case; anything unrecognised is reported rather than
guessed at.
"""

import csv
import io

from .models import ImportedRow, IssueType, Member, Priority, WorkStatus

ROWS = 2000

# What each field is called in the exports people actually have. First match wins.
COLUMNS = {
    "title": ("summary", "title", "name", "card name", "task name"),
    "description": ("description", "notes", "card description", "body"),
    "points": (
        "story points",
        "points",
        "story point estimate",
        "custom field (story points)",
        "estimate",
    ),
    "status": ("status", "state", "list", "list name", "column"),
    "type": ("issue type", "type", "work type"),
    "priority": ("priority",),
    "assignee": ("assignee", "owner", "member", "members", "assigned to"),
}

STATUSES = {
    "to do": WorkStatus.TODO,
    "todo": WorkStatus.TODO,
    "backlog": WorkStatus.TODO,
    "open": WorkStatus.TODO,
    "new": WorkStatus.TODO,
    "selected for development": WorkStatus.TODO,
    "in progress": WorkStatus.IN_PROGRESS,
    "in-progress": WorkStatus.IN_PROGRESS,
    "doing": WorkStatus.IN_PROGRESS,
    "in review": WorkStatus.IN_PROGRESS,
    "review": WorkStatus.IN_PROGRESS,
    "done": WorkStatus.DONE,
    "closed": WorkStatus.DONE,
    "complete": WorkStatus.DONE,
    "completed": WorkStatus.DONE,
    "resolved": WorkStatus.DONE,
    "shipped": WorkStatus.DONE,
}

TYPES = {
    "story": IssueType.STORY,
    "user story": IssueType.STORY,
    "epic": IssueType.STORY,
    "bug": IssueType.BUG,
    "defect": IssueType.BUG,
    "task": IssueType.TASK,
    "sub-task": IssueType.TASK,
    "subtask": IssueType.TASK,
    "chore": IssueType.TASK,
    "feature": IssueType.FEATURE,
    "improvement": IssueType.FEATURE,
    "enhancement": IssueType.FEATURE,
}


PRIORITIES = {
    "highest": Priority.HIGH,
    "critical": Priority.HIGH,
    "blocker": Priority.HIGH,
    "urgent": Priority.HIGH,
    "high": Priority.HIGH,
    "major": Priority.HIGH,
    "medium": Priority.MEDIUM,
    "normal": Priority.MEDIUM,
    "low": Priority.LOW,
    "lowest": Priority.LOW,
    "minor": Priority.LOW,
    "trivial": Priority.LOW,
}


def read_csv(text: str, members: list[Member]) -> tuple[list[ImportedRow], list[str]]:
    """Rows ready to import, and everything a person should know before importing.

    Finished work is left out: it would arrive with today's date on it and put
    work the team did months ago into this sprint's burndown and velocity.
    """
    reader = csv.DictReader(io.StringIO(text))
    headings = {(name or "").strip().lower(): name for name in (reader.fieldnames or [])}
    found = {}
    for field, names in COLUMNS.items():
        for name in names:
            if name in headings:
                found[field] = headings[name]
                break
    if "title" not in found:
        return [], [
            "No title column found. One of Summary, Title or Name has to be there; "
            f"this file has: {', '.join(headings) or 'no headings'}."
        ]

    people = {member.email.lower(): member for member in members}
    people.update({member.name.lower(): member for member in members})
    rows: list[ImportedRow] = []
    warnings: list[str] = []
    blank, finished, unmatched, unreadable = 0, 0, set(), 0

    for entry in reader:
        if len(rows) >= ROWS:
            warnings.append(f"Only the first {ROWS} rows were read.")
            break
        title = (entry.get(found["title"]) or "").strip()
        if not title:
            blank += 1
            continue
        status = _looked_up(entry, found, "status", STATUSES, WorkStatus.TODO)
        if status is WorkStatus.DONE:
            finished += 1
            continue
        points, ok = _points(entry.get(found.get("points", "")) or "")
        unreadable += 0 if ok else 1
        named = (entry.get(found.get("assignee", "")) or "").strip()
        member = people.get(named.lower())
        if named and not member:
            unmatched.add(named)
        rows.append(
            ImportedRow(
                title=title[:200],
                description=(entry.get(found.get("description", "")) or "").strip()[:4000],
                issue_type=_looked_up(entry, found, "type", TYPES, IssueType.STORY),
                priority=_looked_up(entry, found, "priority", PRIORITIES, Priority.MEDIUM),
                story_points=points,
                status=status,
                assignee_id=member.id if member else None,
                assignee_name=member.name if member else named,
            )
        )

    if blank:
        warnings.append(f"{blank} rows had no title and were skipped.")
    if finished:
        warnings.append(
            f"{finished} finished stories were left out: importing them would date work "
            f"the team already did to today."
        )
    if unreadable:
        warnings.append(
            f"{unreadable} rows had points that are not a number, so they came in at 0."
        )
    if unmatched:
        listed = ", ".join(sorted(unmatched)[:5])
        warnings.append(
            f"Nobody here matches {listed}, so those stories arrive unassigned. "
            f"The planner can place them."
        )
    if not rows and not warnings:
        warnings.append("That file has no rows to import.")
    return rows, warnings


def _looked_up(entry: dict, found: dict, field: str, table: dict, fallback):
    value = (entry.get(found.get(field, "")) or "").strip().lower()
    return table.get(value, fallback)


def _points(value: str) -> tuple[int, bool]:
    text = value.strip()
    if not text:
        return 0, True
    try:
        # "3.0" and "3" both appear in exports; anything else is not a number.
        return max(0, round(float(text))), True
    except ValueError:
        return 0, False
