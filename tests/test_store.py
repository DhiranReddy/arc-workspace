"""MongoStore's write path, exercised without a running MongoDB."""

from uuid import uuid4

from app.models import Issue, Project, Sprint
from app.store import MemoryStore, MongoStore


class RecordingStore(MongoStore):
    """MongoStore with the database calls replaced by a log of what it would write."""

    def __init__(self) -> None:
        MemoryStore.__init__(self)
        self.writes: list[tuple[str, str]] = []
        self.deletes: list[tuple[str, str]] = []

    def _write(self, collection_name: str, record) -> None:
        self.writes.append((collection_name, str(record.id)))

    def delete_invitation(self, invitation_id) -> None:
        self.deletes.append(('invitations', str(invitation_id)))
        MemoryStore.delete_invitation(self, invitation_id)


def test_every_write_persists_once_and_lands_in_memory() -> None:
    store = RecordingStore()
    owner = uuid4()
    project = store.add_project(Project(name='Atlas', key='ATL', owner_id=owner))
    sprint = store.add_sprint(
        Sprint(
            project_id=project.id,
            name='Sprint 1',
            start_date='2026-09-07',
            end_date='2026-09-18',
            committed_story_points=20,
        )
    )
    issue = store.add_issue(Issue(sprint_id=sprint.id, title='Work'))
    issue.title = 'Renamed'
    store.save_issue(issue)

    # One write per call: no double-persisting through both an override and _put.
    assert store.writes == [
        ('projects', str(project.id)),
        ('sprints', str(sprint.id)),
        ('issues', str(issue.id)),
        ('issues', str(issue.id)),
    ]
    # And the in-memory mirror stays in step, since reads never touch the database.
    assert store.get_project(project.id) is project
    assert store.get_sprint(sprint.id) is sprint
    assert store.get_issue(issue.id).title == 'Renamed'


def test_the_collections_map_covers_every_dict_write_goes_to() -> None:
    store = RecordingStore()
    for collection_name in MongoStore.collections:
        assert isinstance(getattr(store, collection_name), dict)
