from uuid import UUID

from pymongo import MongoClient

from .config import settings
from .models import Holiday, Invitation, Issue, Member, Project, Sprint, WorkLog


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
        sprint_ids = {
            sprint.id for sprint in self.sprints.values() if sprint.project_id == project.id
        }
        return [issue for issue in self.issues.values() if issue.sprint_id in sprint_ids]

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


class MongoStore(MemoryStore):
    collections = {
        "members": Member,
        "sprints": Sprint,
        "holidays": Holiday,
        "work_logs": WorkLog,
        "issues": Issue,
        "projects": Project,
        "invitations": Invitation,
    }

    def __init__(self) -> None:
        super().__init__()
        self.client = MongoClient(settings.mongodb_url, serverSelectionTimeoutMS=500)
        self.database = self.client[settings.mongodb_database]
        self.client.admin.command("ping")
        self._load()
        for document in self.database["users"].find():
            document.pop("_id", None)
            self.users[UUID(document["id"])] = document

    def _load(self) -> None:
        for collection_name, model in self.collections.items():
            target = getattr(self, collection_name)
            for document in self.database[collection_name].find():
                document.pop("_id", None)
                record = model.model_validate(document)
                target[record.id] = record

    def _write(self, collection_name: str, record) -> None:
        document = record.model_dump(mode="json")
        self.database[collection_name].replace_one(
            {"_id": str(record.id)},
            {"_id": str(record.id), **document},
            upsert=True,
        )

    def _put(self, collection_name: str, record):
        self._write(collection_name, record)
        return super()._put(collection_name, record)

    def add_user(self, user: dict[str, str]) -> dict[str, str]:
        self.database["users"].replace_one(
            {"_id": user["id"]},
            {"_id": user["id"], **user},
            upsert=True,
        )
        return super().add_user(user)

    def delete_invitation(self, invitation_id: UUID) -> None:
        self.database["invitations"].delete_one({"_id": str(invitation_id)})
        super().delete_invitation(invitation_id)

    def delete_holiday(self, holiday_id: UUID) -> None:
        self.database["holidays"].delete_one({"_id": str(holiday_id)})
        super().delete_holiday(holiday_id)

    def delete_issue(self, issue_id: UUID) -> None:
        self.database["issues"].delete_one({"_id": str(issue_id)})
        super().delete_issue(issue_id)

    def delete_sprint(self, sprint_id: UUID) -> None:
        self.database["sprints"].delete_one({"_id": str(sprint_id)})
        super().delete_sprint(sprint_id)


def build_store() -> MemoryStore:
    """Build the configured store.

    A configured MONGODB_URL that cannot be reached is fatal on purpose: falling
    back to memory would accept writes and lose them on the next restart.
    """
    if not settings.mongodb_url:
        return MemoryStore()
    return MongoStore()


store = build_store()
