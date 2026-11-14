"""MongoStore, exercised against an in-process MongoDB.

This is the production read path: it used to load every document into RAM at
startup and scan, so a query cost time proportional to all data rather than to
the project asked about. Everything below runs the real query code.
"""

import mongomock
import pytest

from app import store as store_module
from app.models import (
    Holiday,
    Invitation,
    Issue,
    Member,
    Project,
    Sprint,
    Timer,
    WorkLog,
    WorkStatus,
)
from app.store import MongoStore


@pytest.fixture
def store(monkeypatch) -> MongoStore:
    monkeypatch.setattr("app.store.MongoClient", mongomock.MongoClient)
    monkeypatch.setattr("app.store.settings.mongodb_url", "mongodb://fake")
    return MongoStore()


def test_database_configuration_cannot_silently_select_one_store(monkeypatch) -> None:
    monkeypatch.setattr(store_module.settings, "database_url", "postgresql://db.example/arc")
    monkeypatch.setattr(store_module.settings, "mongodb_url", "mongodb://mongo.example/arc")

    with pytest.raises(RuntimeError, match="Configure exactly one durable database"):
        store_module.build_store()


def test_mongodb_is_the_selected_durable_store_when_configured(monkeypatch) -> None:
    class SelectedMongoStore:
        pass

    monkeypatch.setattr(store_module.settings, "database_url", None)
    monkeypatch.setattr(store_module.settings, "mongodb_url", "mongodb://mongo.example/arc")
    monkeypatch.setattr(store_module, "MongoStore", SelectedMongoStore)

    assert isinstance(store_module.build_store(), SelectedMongoStore)


def a_project(store: MongoStore, owner, *members) -> Project:
    return store.add_project(
        Project(name="Atlas", key="ATL", owner_id=owner, member_ids=[owner, *members])
    )


def a_story(store: MongoStore, project: Project, sprint: Sprint, title: str, points=3) -> Issue:
    return store.add_issue(
        Issue(project_id=project.id, sprint_id=sprint.id, title=title, story_points=points)
    )


def a_sprint(store: MongoStore, project: Project, name="Sprint 1") -> Sprint:
    return store.add_sprint(
        Sprint(
            project_id=project.id,
            name=name,
            start_date="2026-09-07",
            end_date="2026-09-18",
            committed_story_points=20,
        )
    )


def test_a_written_record_reads_back(store: MongoStore) -> None:
    from uuid import uuid4

    project = a_project(store, uuid4())
    sprint = a_sprint(store, project)
    issue = a_story(store, project, sprint, "Ship it", 5)

    assert store.get_project(project.id).name == "Atlas"
    assert store.get_sprint(sprint.id).name == "Sprint 1"
    assert store.get_issue(issue.id).title == "Ship it"
    # Nothing is mirrored locally, so this came from the database.
    assert store.issues == {}


def test_an_update_replaces_rather_than_duplicates(store: MongoStore) -> None:
    from uuid import uuid4

    project = a_project(store, uuid4())
    sprint = a_sprint(store, project)
    issue = a_story(store, project, sprint, "Draft")
    issue.title = "Renamed"
    issue.status = WorkStatus.DONE
    store.save_issue(issue)

    found = store.get_sprint_issues(sprint.id)
    assert len(found) == 1
    assert found[0].title == "Renamed"
    assert found[0].status is WorkStatus.DONE


def test_timer_settlement_reads_only_matching_project_stories(store: MongoStore) -> None:
    from uuid import uuid4

    project_id, other_project_id = uuid4(), uuid4()
    issue_id, other_issue_id = uuid4(), uuid4()
    matching = store.save_timer(
        Timer(
            id=uuid4(),
            project_id=project_id,
            issue_id=issue_id,
            banked=3600,
            settling=True,
            work_log_id=uuid4(),
        )
    )
    store.save_timer(Timer(id=uuid4(), project_id=project_id, issue_id=other_issue_id))
    store.save_timer(Timer(id=uuid4(), project_id=other_project_id, issue_id=issue_id))

    assert store.get_issue_timers(project_id, [issue_id]) == [matching]
    assert store.get_issue_timers(project_id, []) == []
    assert store.get_timer(matching.id).work_log_id == matching.work_log_id
    sprint = a_sprint(store, a_project(store, matching.id))
    log = WorkLog(
        id=matching.work_log_id,
        sprint_id=sprint.id,
        member_id=matching.id,
        title="Retried timer",
        hours_worked=1,
        issue_id=issue_id,
    )
    store.add_work_log(log)
    store.add_work_log(log)
    assert store.get_sprint_work_logs(sprint) == [log]


def test_reads_are_scoped_to_the_project_asked_about(store: MongoStore) -> None:
    from uuid import uuid4

    owner = uuid4()
    mine = a_project(store, owner)
    theirs = store.add_project(Project(name="Other", key="OTH", owner_id=uuid4()))
    my_sprint = a_sprint(store, mine)
    their_sprint = a_sprint(store, theirs, "Theirs")
    a_story(store, mine, my_sprint, "Mine")
    a_story(store, theirs, their_sprint, "Theirs")
    store.add_work_log(
        WorkLog(sprint_id=my_sprint.id, member_id=owner, title="mine", hours_worked=4)
    )
    store.add_work_log(
        WorkLog(sprint_id=their_sprint.id, member_id=owner, title="theirs", hours_worked=4)
    )

    assert [i.title for i in store.get_project_issues(mine)] == ["Mine"]
    assert [log.title for log in store.get_project_work_logs(mine)] == ["mine"]
    assert [s.name for s in store.get_project_sprints(mine.id)] == ["Sprint 1"]


def test_conditional_story_write_rejects_two_edits_of_the_same_version(store: MongoStore) -> None:
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from uuid import uuid4

    from app.store import MemoryStore

    for database in [store, MemoryStore()]:
        original = database.add_issue(Issue(project_id=uuid4(), title="Original"))
        barrier = Barrier(2)

        def edit(title):
            draft = database.get_issue(original.id).model_copy(deep=True)
            version = draft.version
            draft.title = title
            barrier.wait(timeout=5)
            return database.compare_and_save_issue(draft, version)

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(edit, ["First", "Second"]))
        winners = [result for result in results if result is not None]
        assert len(winners) == 1
        assert database.get_issue(original.id).version == 2
        assert database.get_issue(original.id).title == winners[0].title
        # A stale write must never recreate a deleted story.
        database.delete_issue(original.id)
        assert database.compare_and_save_issue(winners[0], 2) is None
        assert database.get_issue(original.id) is None


def test_members_come_back_in_the_project_order(store: MongoStore) -> None:
    from uuid import uuid4

    ada, grace, alan = uuid4(), uuid4(), uuid4()
    for member_id, name in [(ada, "Ada"), (grace, "Grace"), (alan, "Alan")]:
        store.add_member(Member(id=member_id, name=name, email=f"{name.lower()}@example.com"))
    project = a_project(store, ada, grace, alan)

    assert [m.name for m in store.get_project_members(project)] == ["Ada", "Grace", "Alan"]


def test_leave_is_found_for_the_project_team_only(store: MongoStore) -> None:
    from uuid import uuid4

    ada, outsider = uuid4(), uuid4()
    project = a_project(store, ada)
    store.add_holiday(Holiday(member_id=ada, start_date="2026-09-09", end_date="2026-09-11"))
    store.add_holiday(Holiday(member_id=outsider, start_date="2026-09-09", end_date="2026-09-11"))

    assert len(store.get_project_holidays(project)) == 1


def test_a_user_is_found_by_id_and_by_email(store: MongoStore) -> None:
    from uuid import uuid4

    user_id = uuid4()
    store.add_user({"id": str(user_id), "name": "Ada", "email": "ada@example.com"})

    assert store.get_user(user_id)["name"] == "Ada"
    assert store.find_user_by_email("ada@example.com")["name"] == "Ada"
    assert store.find_user_by_email("nobody@example.com") is None
    # Mongo's own _id must not leak into the API response.
    assert "_id" not in store.get_user(user_id)


def test_a_person_sees_projects_they_own_and_projects_they_joined(store: MongoStore) -> None:
    from uuid import uuid4

    ada, grace = uuid4(), uuid4()
    store.add_project(Project(name="Ada owns", key="AAA", owner_id=ada, member_ids=[ada]))
    store.add_project(
        Project(name="Ada joined", key="BBB", owner_id=grace, member_ids=[grace, ada])
    )
    store.add_project(Project(name="Not Ada", key="CCC", owner_id=grace, member_ids=[grace]))

    assert sorted(p.name for p in store.get_user_projects(ada)) == ["Ada joined", "Ada owns"]


def test_project_team_invitation_and_sprint_pages_are_bounded_in_mongodb(
    store: MongoStore,
) -> None:
    from uuid import uuid4

    owner = uuid4()
    project = a_project(store, owner)
    for index in range(3):
        store.add_project(Project(name=f"Workspace {index}", key=f"W{index}", owner_id=owner))
    member_ids = [uuid4() for _ in range(3)]
    project.member_ids.extend(member_ids)
    store.save_project(project)
    for index, member_id in enumerate(member_ids):
        store.add_member(
            Member(id=member_id, name=f"Person {index}", email=f"p{index}@example.com")
        )
    for index in range(3):
        a_sprint(store, project, f"Sprint {index}")
        store.add_invitation(
            Invitation(
                project_id=project.id,
                invited_by=owner,
                email=f"invite{index}@example.com",
            )
        )

    project_page, project_total = store.get_user_projects_page(owner, 1, 2)
    member_page, member_total = store.get_project_members_page(project, 1, 2)
    sprint_page, sprint_total = store.get_project_sprints_page(project.id, 1, 2)
    invitation_page, invitation_total = store.get_project_invitations_page(project.id, 1, 2)

    assert project_total == 4 and len(project_page) == 2
    assert {member.id for member in member_page} == set(member_ids[:2])
    assert member_total == 4 and len(member_page) == 2
    assert sprint_total == 3 and len(sprint_page) == 2
    assert invitation_total == 3 and len(invitation_page) == 2


def test_deleting_removes_the_record(store: MongoStore) -> None:
    from uuid import uuid4

    project = a_project(store, uuid4())
    sprint = a_sprint(store, project)
    issue = a_story(store, project, sprint, "Gone", 1)

    store.delete_issue(issue.id)
    assert store.get_issue(issue.id) is None
    store.delete_sprint(sprint.id)
    assert store.get_sprint(sprint.id) is None


def test_project_counter_is_removed_with_its_project(store: MongoStore) -> None:
    from uuid import uuid4

    project = a_project(store, uuid4())
    assert store.next_issue_number(project.id) == 1
    assert store.database["counters"].find_one({"_id": str(project.id)})

    store.delete_project_counter(project.id)

    assert store.database["counters"].find_one({"_id": str(project.id)}) is None


def test_a_project_key_is_unique_per_owner(store: MongoStore) -> None:
    from uuid import uuid4

    ada = uuid4()
    a_project(store, ada)
    assert store.find_project_by_key(ada, "ATL").name == "Atlas"
    assert store.find_project_by_key(uuid4(), "ATL") is None


def test_invitations_are_scoped_and_removable(store: MongoStore) -> None:
    from uuid import uuid4

    project = a_project(store, uuid4())
    other = store.add_project(Project(name="Other", key="OTH", owner_id=uuid4()))
    kept = store.add_invitation(
        Invitation(project_id=project.id, invited_by=project.owner_id, email="a@example.com")
    )
    store.add_invitation(
        Invitation(project_id=other.id, invited_by=other.owner_id, email="b@example.com")
    )

    assert [i.email for i in store.get_project_invitations(project.id)] == ["a@example.com"]
    store.delete_invitation(kept.id)
    assert store.get_project_invitations(project.id) == []


def test_every_field_a_query_filters_on_has_an_index(store: MongoStore) -> None:
    """Without these, Mongo scans the collection and the fix is undone."""
    wanted = {**MongoStore.indexes, **MongoStore.unique_indexes}
    for collection_name, fields in wanted.items():
        indexed = {
            key
            for spec in store.database[collection_name].index_information().values()
            for key, _ in spec["key"]
        }
        assert set(fields) <= indexed, f"{collection_name} is missing an index"
