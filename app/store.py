from datetime import date
from uuid import UUID

from pymongo import MongoClient

from .config import settings
from .models import (
    Holiday,
    Invitation,
    Issue,
    Member,
    Memory,
    Project,
    Sprint,
    WorkEntry,
    WorkLog,
)


class MemoryStore:
    def __init__(self) -> None:
        self.members: dict[UUID, Member] = {}
        self.sprints: dict[UUID, Sprint] = {}
        self.holidays: dict[UUID, Holiday] = {}
        self.work_logs: dict[UUID, WorkLog] = {}
        self.issues: dict[UUID, Issue] = {}
        self.users: dict[UUID, dict[str, str]] = {}
        self.projects: dict[UUID, Project] = {}
        self.invitations: dict[UUID, Invitation] = {}
        self.memories: dict[UUID, Memory] = {}
        self.work_entries: dict[UUID, WorkEntry] = {}

    def _put(self, collection_name: str, record):
        """Single write path. MongoStore overrides this one method to persist."""
        getattr(self, collection_name)[record.id] = record
        return record

    def add_member(self, member: Member) -> Member:
        return self._put("members", member)

    def add_sprint(self, sprint: Sprint) -> Sprint:
        return self._put("sprints", sprint)

    def save_sprint(self, sprint: Sprint) -> Sprint:
        return self._put("sprints", sprint)

    def add_holiday(self, holiday: Holiday) -> Holiday:
        return self._put("holidays", holiday)

    def add_work_log(self, work_log: WorkLog) -> WorkLog:
        return self._put("work_logs", work_log)

    def add_issue(self, issue: Issue) -> Issue:
        return self._put("issues", issue)

    def save_issue(self, issue: Issue) -> Issue:
        return self._put("issues", issue)

    def get_issue(self, issue_id: UUID) -> Issue | None:
        return self.issues.get(issue_id)

    def get_sprint_issues(self, sprint_id: UUID) -> list[Issue]:
        return [issue for issue in self.issues.values() if issue.sprint_id == sprint_id]

    def get_sprint(self, sprint_id: UUID) -> Sprint | None:
        return self.sprints.get(sprint_id)

    def get_project_holidays(self, project: Project) -> list[Holiday]:
        return [
            holiday
            for holiday in self.holidays.values()
            if holiday.member_id in project.member_ids
        ]

    def get_sprint_work_logs(self, sprint: Sprint) -> list[WorkLog]:
        return [log for log in self.work_logs.values() if log.sprint_id == sprint.id]

    def get_project_issues(self, project: Project) -> list[Issue]:
        return [issue for issue in self.issues.values() if issue.project_id == project.id]

    def get_backlog(self, project_id: UUID) -> list[Issue]:
        """Stories collected but not yet scheduled into a sprint."""
        return [
            issue
            for issue in self.issues.values()
            if issue.project_id == project_id and issue.sprint_id is None
        ]

    def get_project_work_logs(self, project: Project) -> list[WorkLog]:
        sprint_ids = {
            sprint.id for sprint in self.sprints.values() if sprint.project_id == project.id
        }
        return [log for log in self.work_logs.values() if log.sprint_id in sprint_ids]

    def find_user_by_email(self, email: str) -> dict[str, str] | None:
        return next((user for user in self.users.values() if user["email"] == email.lower()), None)

    def get_user(self, user_id: UUID) -> dict[str, str] | None:
        return self.users.get(user_id)

    def add_user(self, user: dict[str, str]) -> dict[str, str]:
        self.users[UUID(user["id"])] = user
        return user

    def add_project(self, project: Project) -> Project:
        return self._put("projects", project)

    def save_project(self, project: Project) -> Project:
        return self._put("projects", project)

    def get_project(self, project_id: UUID) -> Project | None:
        return self.projects.get(project_id)

    def get_member(self, member_id: UUID) -> Member | None:
        return self.members.get(member_id)

    def get_holiday(self, holiday_id: UUID) -> Holiday | None:
        return self.holidays.get(holiday_id)

    def get_project_sprints(self, project_id: UUID) -> list[Sprint]:
        return [sprint for sprint in self.sprints.values() if sprint.project_id == project_id]

    def get_project_invitations(self, project_id: UUID) -> list[Invitation]:
        return [
            invitation
            for invitation in self.invitations.values()
            if invitation.project_id == project_id
        ]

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

    def get_project_members(self, project: Project) -> list[Member]:
        return [
            self.members[member_id]
            for member_id in project.member_ids
            if member_id in self.members
        ]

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
        self.issues.pop(issue_id, None)

    def delete_sprint(self, sprint_id: UUID) -> None:
        self.sprints.pop(sprint_id, None)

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
        "members": Member,
        "sprints": Sprint,
        "holidays": Holiday,
        "work_logs": WorkLog,
        "issues": Issue,
        "projects": Project,
        "invitations": Invitation,
        "memories": Memory,
        "work_entries": WorkEntry,
    }

    # The field each query filters on. Anything read by a non-id field needs one
    # of these, or Mongo falls back to a collection scan and we are back where
    # we started.
    indexes = {
        "sprints": ["project_id"],
        "issues": ["sprint_id", "assignee_id", "project_id"],
        "work_logs": ["sprint_id", "member_id"],
        "holidays": ["member_id"],
        "invitations": ["project_id", "email"],
        "projects": ["owner_id", "member_ids"],
        "memories": ["project_id"],
        "work_entries": ["member_id", "project_id", "day"],
    }

    # Constraints the data depends on, not just lookups. Declared apart from the
    # plain indexes above because creating both on one field conflicts.
    unique_indexes = {
        "users": ["email", "id"],
    }

    def __init__(self) -> None:
        super().__init__()
        self.client = MongoClient(settings.mongodb_url, serverSelectionTimeoutMS=500)
        self.database = self.client[settings.mongodb_database]
        self.client.admin.command("ping")
        self._ensure_indexes()

    def _ensure_indexes(self) -> None:
        for collection_name, fields in self.indexes.items():
            for field in fields:
                self.database[collection_name].create_index(field)
        for collection_name, fields in self.unique_indexes.items():
            for field in fields:
                self.database[collection_name].create_index(field, unique=True)
        # One project key per owner, enforced by the database rather than only
        # by the check in the router, which two concurrent requests can both pass.
        self.database["projects"].create_index([("owner_id", 1), ("key", 1)], unique=True)

    # -- reading ---------------------------------------------------------

    def _one(self, collection_name: str, model, **query):
        document = self.database[collection_name].find_one(query)
        return model.model_validate(document) if document else None

    def _many(self, collection_name: str, model, **query) -> list:
        found = self.database[collection_name].find(query)
        return [model.model_validate(document) for document in found]

    def get_issue(self, issue_id: UUID) -> Issue | None:
        return self._one("issues", Issue, id=str(issue_id))

    def get_sprint(self, sprint_id: UUID) -> Sprint | None:
        return self._one("sprints", Sprint, id=str(sprint_id))

    def get_project(self, project_id: UUID) -> Project | None:
        return self._one("projects", Project, id=str(project_id))

    def get_member(self, member_id: UUID) -> Member | None:
        return self._one("members", Member, id=str(member_id))

    def get_holiday(self, holiday_id: UUID) -> Holiday | None:
        return self._one("holidays", Holiday, id=str(holiday_id))

    def get_invitation(self, invitation_id: UUID) -> Invitation | None:
        return self._one("invitations", Invitation, id=str(invitation_id))

    def get_sprint_issues(self, sprint_id: UUID) -> list[Issue]:
        return self._many("issues", Issue, sprint_id=str(sprint_id))

    def get_memory(self, memory_id: UUID) -> Memory | None:
        return self._one("memories", Memory, id=str(memory_id))

    def get_project_memories(self, project_id: UUID) -> list[Memory]:
        return self._many("memories", Memory, project_id=str(project_id))

    def get_work_entry(self, entry_id: UUID) -> WorkEntry | None:
        return self._one("work_entries", WorkEntry, id=str(entry_id))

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

    def get_project_invitations(self, project_id: UUID) -> list[Invitation]:
        return self._many("invitations", Invitation, project_id=str(project_id))

    def _sprint_ids(self, project: Project) -> list[str]:
        return [
            document["id"]
            for document in self.database["sprints"].find(
                {"project_id": str(project.id)}, {"id": 1}
            )
        ]

    def get_project_issues(self, project: Project) -> list[Issue]:
        return self._many("issues", Issue, project_id=str(project.id))

    def get_backlog(self, project_id: UUID) -> list[Issue]:
        return self._many("issues", Issue, project_id=str(project_id), sprint_id=None)

    def get_project_work_logs(self, project: Project) -> list[WorkLog]:
        return self._many("work_logs", WorkLog, sprint_id={"$in": self._sprint_ids(project)})

    def get_project_holidays(self, project: Project) -> list[Holiday]:
        member_ids = [str(member_id) for member_id in project.member_ids]
        return self._many("holidays", Holiday, member_id={"$in": member_ids})

    def get_project_members(self, project: Project) -> list[Member]:
        member_ids = [str(member_id) for member_id in project.member_ids]
        members = self._many("members", Member, id={"$in": member_ids})
        found = {member.id: member for member in members}
        # Preserved in the project's own order, which is how the lead sees them.
        return [found[member_id] for member_id in project.member_ids if member_id in found]

    def get_user_projects(self, user_id: UUID) -> list[Project]:
        return self._many(
            "projects",
            Project,
            **{"$or": [{"owner_id": str(user_id)}, {"member_ids": str(user_id)}]},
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

    def _write(self, collection_name: str, record) -> None:
        document = record.model_dump(mode="json")
        self.database[collection_name].replace_one(
            {"_id": str(record.id)},
            {"_id": str(record.id), **document},
            upsert=True,
        )

    def _put(self, collection_name: str, record):
        self._write(collection_name, record)
        return record  # Nothing is mirrored, so there is no local copy to update.

    def add_user(self, user: dict[str, str]) -> dict[str, str]:
        self.database["users"].replace_one(
            {"_id": user["id"]},
            {"_id": user["id"], **user},
            upsert=True,
        )
        return user

    def _delete(self, collection_name: str, record_id: UUID) -> None:
        self.database[collection_name].delete_one({"_id": str(record_id)})

    def delete_invitation(self, invitation_id: UUID) -> None:
        self._delete("invitations", invitation_id)

    def delete_holiday(self, holiday_id: UUID) -> None:
        self._delete("holidays", holiday_id)

    def delete_issue(self, issue_id: UUID) -> None:
        self._delete("issues", issue_id)

    def delete_sprint(self, sprint_id: UUID) -> None:
        self._delete("sprints", sprint_id)

    def delete_memory(self, memory_id: UUID) -> None:
        self._delete("memories", memory_id)

    def delete_work_entry(self, entry_id: UUID) -> None:
        self._delete("work_entries", entry_id)


def build_store() -> MemoryStore:
    """Build the configured store.

    A configured MONGODB_URL that cannot be reached is fatal on purpose: falling
    back to memory would accept writes and lose them on the next restart.
    """
    if not settings.mongodb_url:
        return MemoryStore()
    return MongoStore()


store = build_store()
