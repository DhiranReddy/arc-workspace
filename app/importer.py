"""Reading a Jira or Trello CSV export into stories.

Every team arriving from another tool has one of these, and retyping a backlog
is how an evaluation ends. Columns are matched by the names those tools export,
in any order and any case; anything unrecognised is reported rather than
guessed at.
"""

import csv
import io
import re
from datetime import date, datetime

from .models import ImportedRow, IssueType, Member, Priority, Sprint, WorkStatus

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
    "labels": ("labels", "label", "tags", "tag", "card labels"),
    "sprint": ("sprint", "sprint name", "iteration", "iteration name"),
    "completed": (
        "completed on",
        "completion date",
        "resolved",
        "resolution date",
        "done date",
    ),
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


def read_csv(
    text: str, members: list[Member], sprints: list[Sprint] | tuple[Sprint, ...] = ()
) -> tuple[list[ImportedRow], list[str]]:
    """Rows ready to import, and everything a person should know before importing.

    Finished work needs both an existing sprint and an in-range completion date;
    without those facts it is left out rather than guessed into the history.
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
    sprint_by_name = {sprint.name.strip().lower(): sprint for sprint in sprints}
    rows: list[ImportedRow] = []
    warnings: list[str] = []
    blank, finished, recovered, unmatched, unreadable, adjusted_labels = 0, 0, 0, set(), 0, 0

    for entry in reader:
        if len(rows) >= ROWS:
            warnings.append(f"Only the first {ROWS} rows were read.")
            break
        title = (entry.get(found["title"]) or "").strip()
        if not title:
            blank += 1
            continue
        status = _looked_up(entry, found, "status", STATUSES, WorkStatus.TODO)
        sprint = None
        completed_on = None
        if status is WorkStatus.DONE:
            sprint_name = (entry.get(found.get("sprint", "")) or "").strip().lower()
            sprint = sprint_by_name.get(sprint_name)
            completed_on = _date(entry.get(found.get("completed", "")) or "")
            if (
                not sprint
                or not completed_on
                or not sprint.start_date <= completed_on <= sprint.end_date
            ):
                finished += 1
                continue
            recovered += 1
        points, ok = _points(entry.get(found.get("points", "")) or "")
        unreadable += 0 if ok else 1
        named = (entry.get(found.get("assignee", "")) or "").strip()
        member = people.get(named.lower())
        if named and not member:
            unmatched.add(named)
        labels, labels_adjusted = _labels(entry.get(found.get("labels", "")) or "")
        adjusted_labels += int(labels_adjusted)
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
                labels=labels,
                sprint_id=sprint.id if sprint else None,
                sprint_name=sprint.name if sprint else "",
                completed_on=completed_on,
            )
        )

    if blank:
        warnings.append(f"{blank} rows had no title and were skipped.")
    if finished:
        warnings.append(
            f"{finished} finished stories were left out because they need an existing sprint "
            f"and a completion date inside that sprint."
        )
    if recovered:
        warnings.append(
            f"{recovered} finished {'story' if recovered == 1 else 'stories'} will be restored "
            f"to sprint history using the supplied completion dates."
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
    if adjusted_labels:
        warnings.append(
            f"{adjusted_labels} rows had labels shortened or limited to 10 valid labels."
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


def _labels(value: str) -> tuple[list[str], bool]:
    """Read the delimiters used by Jira and Trello without creating unsafe labels."""
    raw = [part.strip().lower() for part in re.split(r"[,;|]", value) if part.strip()]
    normalized = list(dict.fromkeys(part[:30] for part in raw if part[:30]))[:10]
    return normalized, len(raw) > 10 or any(len(part) > 30 for part in raw)


def _date(value: str) -> date | None:
    """Read unambiguous ISO and common Jira export dates; never guess day/month order."""
    text = value.strip()
    if not text:
        return None
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        pass
    for pattern in ("%d/%b/%y %I:%M %p", "%d/%b/%y", "%d-%b-%Y"):
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            continue
    return None
