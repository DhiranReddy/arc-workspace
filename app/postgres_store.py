"""Durable PostgreSQL JSONB storage using Arc's existing typed repository API.

No records are mirrored in RAM. SQL filters preserve the existing scoped read
paths. The small query adapter intentionally supports only the operators Arc
uses; it is not a general MongoDB implementation. Schema installation is
idempotent and a failed database connection never falls back to memory.
"""

from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import psycopg
from psycopg.types.json import Jsonb
from pymongo.errors import DuplicateKeyError

from .audit_context import context
from .auth import ACCESS_TOKEN_DAYS
from .store import MemoryStore, MongoStore, _mongo_transaction

_transaction = ContextVar("arc_postgres_transaction", default=None)
LOCK = 7174381501
MIGRATION_LOCK = LOCK + 1
SQL_DIRECTORY = Path(__file__).parent / "sql"


def migration_files() -> list[tuple[int, Path]]:
    """Return the complete, contiguous migration chain in application order."""
    migrations = []
    for path in sorted(SQL_DIRECTORY.glob("[0-9][0-9][0-9]_*.sql")):
        migrations.append((int(path.name[:3]), path))
    versions = [version for version, _ in migrations]
    expected = list(range(1, len(migrations) + 1))
    if not migrations or versions != expected:
        raise RuntimeError(f"Arc SQL migrations must be contiguous from 001; found {versions}")
    return migrations


def migrate_schema(connection) -> int:
    """Apply migrations atomically while serializing concurrent starters."""
    migrations = migration_files()
    connection.execute("SELECT pg_advisory_xact_lock(%s)", [MIGRATION_LOCK])
    for _version, path in migrations:
        connection.execute(path.read_text())
    return migrations[-1][0]


def predicate(query):
    """Parameterized JSONB predicates; neither values nor field names become SQL."""
    pieces, args = [], []
    for key, value in query.items():
        if key == "$or":
            children = [predicate(child) for child in value]
            pieces.append(
                "(" + " OR ".join(sql for sql, _ in children) + ")" if children else "FALSE"
            )
            args.extend(arg for _, values in children for arg in values)
        elif isinstance(value, dict):
            for operator, operand in value.items():
                if operator == "$in":
                    children = [predicate({key: item}) for item in operand]
                    pieces.append(
                        "(" + " OR ".join(sql for sql, _ in children) + ")" if children else "FALSE"
                    )
                    args.extend(arg for _, values in children for arg in values)
                elif operator in ("$lt", "$gte", "$lte"):
                    comparison = {"$lt": "<", "$gte": ">=", "$lte": "<="}[operator]
                    pieces.append("data ->> %s " + comparison + " %s")
                    args.extend([key, operand])
                else:
                    raise ValueError(f"Unsupported repository operator: {operator}")
        elif value is None:
            pieces.append("(data -> %s IS NULL OR data @> %s)")
            args.extend([key, Jsonb({key: None})])
        else:
            # Membership reads historically match an array containing a scalar.
            pieces.append("(data @> %s OR data @> %s)")
            args.extend([Jsonb({key: value}), Jsonb({key: [value]})])
    return " AND ".join(pieces) or "TRUE", args


class Rows:
    def __init__(self, collection, query):
        self.collection, self.query = collection, query
        self.order, self.maximum, self.offset = None, None, 0

    def sort(self, field, direction=None):
        self.order = [(field, direction)] if direction is not None else list(field)
        return self

    def limit(self, maximum):
        self.maximum = max(0, maximum)
        return self

    def skip(self, offset):
        self.offset = max(0, offset)
        return self

    def __iter__(self):
        where, args = predicate(self.query)
        sql = "SELECT data FROM arc_records WHERE collection = %s AND " + where
        args = [self.collection.name, *args]
        if self.order:
            sql += " ORDER BY " + ", ".join(
                "data ->> %s " + ("DESC" if direction < 0 else "ASC") for _, direction in self.order
            )
            args.extend(field for field, _ in self.order)
        if self.maximum is not None:
            sql += " LIMIT %s"
            args.append(self.maximum)
        if self.offset:
            sql += " OFFSET %s"
            args.append(self.offset)
        with self.collection.store.connection() as connection:
            records = connection.execute(sql, args).fetchall()
        return iter(row[0] for row in records)


class Collection:
    def __init__(self, store, name):
        self.store, self.name = store, name

    def find(self, query=None, projection=None, **options):
        return Rows(self, query or {})

    def find_one(self, query, **options):
        return next(iter(self.find(query).limit(1)), None)

    def count_documents(self, query):
        where, args = predicate(query)
        with self.store.connection() as connection:
            return connection.execute(
                "SELECT count(*) FROM arc_records WHERE collection = %s AND " + where,
                [self.name, *args],
            ).fetchone()[0]

    def replace_one(self, query, document, upsert=False, **options):
        where, args = predicate(query)
        with self.store.connection(write=True) as connection:
            if upsert:
                connection.execute(
                    "INSERT INTO arc_records(collection, id, data) VALUES (%s, %s, %s) "
                    "ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data",
                    [self.name, str(document["_id"]), Jsonb(document)],
                )
                return SimpleNamespace(matched_count=1)
            result = connection.execute(
                "UPDATE arc_records SET data = %s WHERE collection = %s AND " + where,
                [Jsonb(document), self.name, *args],
            )
            return SimpleNamespace(matched_count=result.rowcount)

    def insert_one(self, document):
        try:
            with self.store.connection(write=True) as connection:
                connection.execute(
                    "INSERT INTO arc_records(collection, id, data) VALUES (%s, %s, %s)",
                    [self.name, str(document["_id"]), Jsonb(document)],
                )
        except psycopg.errors.UniqueViolation as error:
            raise DuplicateKeyError("Duplicate Arc record") from error

    def update_many(self, query, update, **options):
        if set(update) != {"$set"}:
            raise ValueError("Only explicit field updates are supported")
        where, args = predicate(query)
        with self.store.connection(write=True) as connection:
            connection.execute(
                "UPDATE arc_records SET data = data || %s WHERE collection = %s AND " + where,
                [Jsonb(update["$set"]), self.name, *args],
            )

    def delete_many(self, query, **options):
        where, args = predicate(query)
        with self.store.connection(write=True) as connection:
            connection.execute(
                "DELETE FROM arc_records WHERE collection = %s AND " + where,
                [self.name, *args],
            )

    delete_one = delete_many


class Database:
    def __init__(self, store):
        self.store = store

    def __getitem__(self, name):
        if name not in {*MongoStore.collections, "users", "sent", "counters"}:
            raise ValueError("Unknown Arc collection")
        return Collection(self.store, name)


class PostgresStore(MongoStore):
    def __init__(self, url, *, migrate=True):
        MemoryStore.__init__(self)
        self.postgres = True
        self._url = url
        self.database = Database(self)
        with self.connection(write=True) as connection:
            if migrate:
                required_version = migrate_schema(connection)
            else:
                required_version = migration_files()[-1][0]
                if not connection.execute(
                    "SELECT 1 FROM arc_schema_versions WHERE version = %s",
                    [required_version],
                ).fetchone():
                    raise RuntimeError(
                        f"Arc schema version {required_version} is missing; "
                        "run owner migrations first"
                    )
            if not connection.execute(
                "SELECT 1 FROM pg_catalog.pg_trigger "
                "WHERE tgrelid = 'public.arc_records'::regclass "
                "AND tgname = 'arc_records_audit' AND tgenabled IN ('O', 'A')"
            ).fetchone():
                raise RuntimeError("Arc database auditing is disabled; run owner migrations first")
            # Fail at startup, rather than offering a history UI that fails only
            # after accepting domain writes under incomplete runtime grants.
            connection.execute("SELECT id FROM public.arc_audit_log LIMIT 1")

    def get_backlog_page(
        self,
        project_id,
        offset,
        limit,
        *,
        epic_id=None,
        without_epic=False,
        label=None,
    ):
        # The PostgreSQL JSONB bridge has no aggregation adapter yet. Preserve
        # the exact rank semantics there; MongoDB performs this page in-query.
        return MemoryStore.get_backlog_page(
            self,
            project_id,
            offset,
            limit,
            epic_id=epic_id,
            without_epic=without_epic,
            label=label,
        )

    def get_project_issues_page(
        self,
        project_id,
        project_key,
        offset,
        limit,
        *,
        assignee_id=None,
        completed_since=None,
        query_text=None,
    ):
        # Keep the same ranked semantics until the JSONB adapter has an
        # indexed text-search/aggregation plan for these fields.
        return MemoryStore.get_project_issues_page(
            self,
            project_id,
            project_key,
            offset,
            limit,
            assignee_id=assignee_id,
            completed_since=completed_since,
            query_text=query_text,
        )

    @contextmanager
    def connection(self, write=False):
        try:
            active = _transaction.get()
            if active and active[0] is self:
                # Savepoints isolate a handled duplicate claim from its parent transaction.
                with active[1].transaction():
                    if write:
                        self._attribute(active[1])
                    yield active[1]
                return
            with psycopg.connect(self._url, connect_timeout=5) as connection:
                connection.execute("SET LOCAL statement_timeout = '20s'")
                connection.execute("SET LOCAL lock_timeout = '10s'")
                if write:
                    connection.execute("SELECT pg_advisory_xact_lock(%s)", [LOCK])
                self._attribute(connection)
                yield connection
        except psycopg.errors.UniqueViolation as error:
            raise DuplicateKeyError("Duplicate Arc record") from error

    @staticmethod
    def _attribute(connection):
        attribution = context.get() or {}
        connection.execute(
            "SELECT set_config('arc.actor_id', %s, true), set_config('arc.request_id', %s, true)",
            [attribution.get("actor", ""), attribution.get("request", "")],
        )

    def _session_options(self):
        return {}

    def ping(self):
        with self.connection() as connection:
            connection.execute("SELECT 1")

    def audit_page(self, *, actor=None, organization=None, collection=None, before=None, limit=40):
        """Bounded, indexed reads; callers authorize the scope before querying."""
        if actor is None and organization is None:
            raise ValueError("An audit scope is required")
        clauses, args = [], []
        if organization is not None:
            clauses.append("organization_id = %s AND visibility = 'organization'")
            args.append(str(organization))
        else:
            clauses.append("(actor_id = %s OR subject_id = %s)")
            args.extend([str(actor), str(actor)])
        if collection:
            clauses.append("collection = %s")
            args.append(collection)
        if before:
            clauses.append("(at, id) < (%s, %s::uuid)")
            args.extend(before)
        with self.connection() as connection:
            rows = connection.execute(
                "SELECT id, at, actor_id, subject_id, organization_id, project_id, "
                "collection, target_id, operation, changed_fields, request_id "
                "FROM public.arc_audit_log WHERE "
                + " AND ".join(clauses)
                + " ORDER BY at DESC, id DESC LIMIT %s",
                [*args, min(100, max(1, limit)) + 1],
            ).fetchall()
        names = (
            "id",
            "at",
            "actor_id",
            "subject_id",
            "organization_id",
            "project_id",
            "collection",
            "target_id",
            "operation",
            "changed_fields",
            "request_id",
        )
        return [dict(zip(names, row, strict=True)) for row in rows]

    def sum_workspace_payload_bytes(self, collection, *, exclude_id=None, **query):
        # ponytail: no aggregate in the JSONB bridge, so this reads the matching records;
        # add a SQL SUM over size_bytes if receipt counts per person grow large.
        return MemoryStore.sum_workspace_payload_bytes(
            self, collection, exclude_id=exclude_id, **query
        )

    def delete_user(self, user_id):
        # The audit trigger applies the privacy lifecycle when the users row goes.
        self.atomic(lambda: self.database["users"].delete_one({"id": str(user_id)}))

    def _record_change(self, collection_name, target, previous, following):
        # The arc_records_audit trigger writes this history inside the same transaction.
        return None

    def _transactional_write(self, callback):
        # MongoStore's version inspects a Mongo client; here SQL owns the transaction.
        return self.atomic(callback)

    def atomic(self, callback):
        active = _transaction.get()
        if active and active[0] is self:
            return callback()
        with self.connection(write=True) as connection:
            token = _transaction.set((self, connection))
            # The writers inherited from MongoStore check for their own transaction
            # marker; without it they re-enter atomic() forever. No Mongo session.
            mongo_token = _mongo_transaction.set((self, None))
            try:
                return callback()
            finally:
                _mongo_transaction.reset(mongo_token)
                _transaction.reset(token)

    def add_issue(self, issue):
        # SQL transactions own concurrency. Taking the legacy RAM lock inside
        # this transaction can deadlock with another writer taking them in the
        # opposite order.
        def add():
            if not issue.number:
                issue.number = self.next_issue_number(issue.project_id)
            return self._put("issues", issue)

        return self.atomic(add)

    def save_issue(self, issue):
        return self._put("issues", issue)

    def next_issue_number(self, project_id):
        def allocate():
            key = str(project_id)
            counter = self.database["counters"].find_one({"_id": key})
            number = (
                max(counter["issues"] if counter else 0, self._highest_issue_number(project_id)) + 1
            )
            self.database["counters"].replace_one(
                {"_id": key}, {"_id": key, "issues": number}, upsert=True
            )
            return number

        return self.atomic(allocate)

    def claim(self, key):
        now = datetime.now(UTC)

        def attempt():
            with self.connection(write=True) as connection:
                connection.execute(
                    "DELETE FROM arc_records WHERE collection = 'sent' AND data ->> 'at' < %s",
                    [(now - timedelta(days=ACCESS_TOKEN_DAYS + 1)).isoformat()],
                )
            try:
                self.database["sent"].insert_one({"_id": key, "at": now.isoformat()})
            except DuplicateKeyError:
                return False
            return True

        return self.atomic(attempt)
