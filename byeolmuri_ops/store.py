import json
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from time import time
from typing import Any
from uuid import uuid4

# A timed-out collector can resume under a fresh token. The old process cannot
# commit its snapshot after a replacement has claimed the run.
LEASE_SECONDS = 120
RUN_FIELDS = """
    id, requested_by, state, source, requested_at, started_at,
    heartbeat_at, finished_at, window_start, window_end, issue_count, error
"""
INCIDENT_SELECT = """
    SELECT incidents.snapshot, incidents.github_issue_number, incidents.window_start,
           incidents.window_end, incident_analysis.result AS analysis,
           issue_publications.state AS publication_state, issue_publications.reason,
           issue_publications.notification_state, issue_publications.notification_error
    FROM incidents LEFT JOIN incident_analysis USING (play_id)
    LEFT JOIN issue_publications USING (play_id)
"""
SCHEMA = """
CREATE TABLE IF NOT EXISTS config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    collection_enabled INTEGER NOT NULL DEFAULT 1 CHECK (collection_enabled IN (0, 1)),
    lookback_hours INTEGER NOT NULL DEFAULT 24 CHECK (lookback_hours BETWEEN 1 AND 168)
);
INSERT OR IGNORE INTO config (id) VALUES (1);

CREATE TABLE IF NOT EXISTS publication_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    min_users INTEGER NOT NULL CHECK (min_users >= 1),
    daily_limit INTEGER NOT NULL CHECK (daily_limit >= 1),
    updated_at REAL NOT NULL,
    updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    requested_by TEXT NOT NULL,
    request_key TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'succeeded', 'failed')),
    requested_at REAL NOT NULL,
    source TEXT,
    started_at REAL,
    heartbeat_at REAL,
    lease_token TEXT,
    lease_until REAL,
    finished_at REAL,
    window_start TEXT,
    window_end TEXT,
    issue_count INTEGER,
    error TEXT,
    UNIQUE (requested_by, request_key)
);

CREATE TABLE IF NOT EXISTS play_snapshot (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    run_id TEXT NOT NULL REFERENCES runs (id),
    issues TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS incidents (
    play_id TEXT PRIMARY KEY,
    github_issue_number INTEGER CHECK (github_issue_number > 0),
    snapshot TEXT NOT NULL,
    window_start TEXT NOT NULL,
    window_end TEXT NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS incident_analysis (
    play_id TEXT PRIMARY KEY REFERENCES incidents (play_id),
    result TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS issue_publications (
    play_id TEXT PRIMARY KEY REFERENCES incidents (play_id),
    state TEXT NOT NULL CHECK (state IN ('held', 'retry', 'creating', 'uncertain', 'linked', 'published')),
    reason TEXT,
    published_at REAL,
    report_count INTEGER,
    affected_users INTEGER,
    notification_state TEXT CHECK (notification_state IN ('pending', 'sending', 'uncertain', 'sent')),
    notification_error TEXT,
    discord_message_id TEXT
);

CREATE TABLE IF NOT EXISTS outbox (
    id TEXT PRIMARY KEY,
    play_id TEXT NOT NULL REFERENCES incidents (play_id),
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at REAL NOT NULL,
    redis_id TEXT,
    published_at REAL,
    last_error TEXT
);
CREATE INDEX IF NOT EXISTS outbox_pending ON outbox (created_at) WHERE redis_id IS NULL;

CREATE TABLE IF NOT EXISTS discord_webhook (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    webhook_url_encrypted BLOB NOT NULL,
    name TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL CHECK (provider IN ('openai', 'gemini', 'compatible')),
    base_url TEXT NOT NULL,
    model_id TEXT NOT NULL,
    api_key_encrypted BLOB,
    updated_by TEXT NOT NULL,
    updated_at REAL NOT NULL
);
"""


class LeaseLost(RuntimeError):
    """수집 작업의 실행 권한이 만료됐다."""


@dataclass(frozen=True)
class Run:
    id: str
    token: str
    started_at: float
    source: str
    lookback_hours: int


class Store:
    def __init__(self, path: Path, clock: Callable[[], float] = time):
        self.path = Path(path)
        self.clock = clock

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys = ON")
            yield db
        finally:
            db.close()

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        with self.connection() as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connection() as db:
            db.execute("PRAGMA journal_mode = WAL")
            db.executescript(SCHEMA)

    @staticmethod
    def _config(db: sqlite3.Connection) -> dict[str, Any]:
        row = db.execute(
            "SELECT collection_enabled, lookback_hours FROM config WHERE id = 1"
        ).fetchone()
        return {
            "collection_enabled": bool(row["collection_enabled"]),
            "lookback_hours": row["lookback_hours"],
        }

    def get_config(self) -> dict[str, Any]:
        with self.connection() as db:
            return self._config(db)

    def update_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self.transaction() as db:
            config = self._config(db) | patch
            db.execute(
                "UPDATE config SET collection_enabled = ?, lookback_hours = ? WHERE id = 1",
                (config["collection_enabled"], config["lookback_hours"]),
            )
            return self._config(db)

    def get_discord_webhook(self) -> dict[str, Any] | None:
        with self.connection() as db:
            row = db.execute(
                "SELECT webhook_url_encrypted, name, updated_at FROM discord_webhook WHERE id = 1"
            ).fetchone()
            return None if row is None else dict(row)

    def set_discord_webhook(
        self, encrypted_url: bytes, name: str, operator: str
    ) -> None:
        with self.transaction() as db:
            db.execute(
                """
                INSERT INTO discord_webhook (id, webhook_url_encrypted, name, updated_by, updated_at)
                VALUES (1, ?, ?, ?, ?)
                ON CONFLICT (id) DO UPDATE SET webhook_url_encrypted = excluded.webhook_url_encrypted,
                    name = excluded.name, updated_by = excluded.updated_by, updated_at = excluded.updated_at
                """,
                (encrypted_url, name, operator, self.clock()),
            )

    def _request_run(
        self, db: sqlite3.Connection, requested_by: str, request_key: str
    ) -> dict[str, Any]:
        db.execute(
            """
            INSERT INTO runs (id, requested_by, request_key, requested_at)
            VALUES (?, ?, ?, ?) ON CONFLICT (requested_by, request_key) DO NOTHING
            """,
            (str(uuid4()), requested_by, request_key, self.clock()),
        )
        row = db.execute(
            f"SELECT {RUN_FIELDS} FROM runs WHERE requested_by = ? AND request_key = ?",
            (requested_by, request_key),
        ).fetchone()
        return dict(row)

    def request_run(self, requested_by: str, request_key: str) -> dict[str, Any]:
        with self.transaction() as db:
            return self._request_run(db, requested_by, request_key)

    def schedule_run(self, slot: str) -> dict[str, Any] | None:
        with self.transaction() as db:
            if not self._config(db)["collection_enabled"]:
                return None
            # Reuse pending manual work, including a run interrupted before
            # its lease expired, so a periodic trigger cannot grow a backlog.
            if db.execute(
                "SELECT 1 FROM runs WHERE state IN ('queued', 'running') LIMIT 1"
            ).fetchone():
                return None
            return self._request_run(db, "timer", slot)

    def get_run(self, run_id: str) -> dict[str, Any] | None:
        with self.connection() as db:
            row = db.execute(
                f"SELECT {RUN_FIELDS} FROM runs WHERE id = ?", (run_id,)
            ).fetchone()
            return None if row is None else dict(row)

    def list_recent_runs(self, limit: int) -> list[dict[str, Any]]:
        with self.connection() as db:
            rows = db.execute(
                f"SELECT {RUN_FIELDS} FROM runs ORDER BY requested_at DESC, rowid DESC LIMIT ?",
                (limit,),
            )
            return [dict(row) for row in rows]

    def claim_run(self, source: str) -> Run | None:
        with self.transaction() as db:
            now = self.clock()
            config = self._config(db)
            if not config["collection_enabled"]:
                return None
            if db.execute(
                "SELECT 1 FROM runs WHERE state = 'running' AND lease_until > ?", (now,)
            ).fetchone():
                return None
            row = db.execute(
                """
                SELECT id FROM runs
                WHERE state = 'queued' OR (state = 'running' AND lease_until <= ?)
                ORDER BY requested_at, rowid LIMIT 1
                """,
                (now,),
            ).fetchone()
            if row is None:
                return None
            run = Run(row["id"], str(uuid4()), now, source, config["lookback_hours"])
            db.execute(
                """
                UPDATE runs SET state = 'running', source = ?, started_at = ?, heartbeat_at = ?,
                    lease_token = ?, lease_until = ?
                WHERE id = ?
                """,
                (source, now, now, run.token, now + LEASE_SECONDS, run.id),
            )
            return run

    def _renew(self, db: sqlite3.Connection, run: Run, now: float) -> None:
        updated = db.execute(
            """
            UPDATE runs SET heartbeat_at = ?, lease_until = ?
            WHERE id = ? AND state = 'running' AND lease_token = ? AND lease_until > ?
            """,
            (now, now + LEASE_SECONDS, run.id, run.token, now),
        )
        if updated.rowcount != 1:
            raise LeaseLost(run.id)

    def heartbeat(self, run: Run) -> None:
        with self.transaction() as db:
            self._renew(db, run, self.clock())

    def fail_run(self, run: Run, error: str) -> None:
        with self.transaction() as db:
            now = self.clock()
            db.execute(
                """
                UPDATE runs SET state = 'failed', error = ?, finished_at = ?, lease_token = NULL, lease_until = NULL
                WHERE id = ? AND state = 'running' AND lease_token = ? AND lease_until > ?
                """,
                (error, now, run.id, run.token, now),
            )

    def save_collection(
        self, run: Run, issues: list[dict[str, Any]], start: str, end: str
    ) -> dict[str, Any]:
        with self.transaction() as db:
            now = self.clock()
            self._renew(db, run, now)
            for issue in issues:
                self._save_issue(db, issue, run.source, start, end, now)
            if run.source == "play":
                # Store membership by run, including an explicitly successful empty result.
                # Incident rows may be retained from older results or updated by fixture runs.
                db.execute(
                    """
                    INSERT INTO play_snapshot (id, run_id, issues) VALUES (1, ?, ?)
                    ON CONFLICT (id) DO UPDATE SET run_id = excluded.run_id, issues = excluded.issues
                    """,
                    (run.id, json.dumps(issues, ensure_ascii=False)),
                )
            db.execute(
                """
                UPDATE runs SET state = 'succeeded', finished_at = ?, window_start = ?, window_end = ?,
                    issue_count = ?, lease_token = NULL, lease_until = NULL
                WHERE id = ?
                """,
                (now, start, end, len(issues), run.id),
            )
            return dict(
                db.execute(
                    f"SELECT {RUN_FIELDS} FROM runs WHERE id = ?", (run.id,)
                ).fetchone()
            )

    @staticmethod
    def _save_issue(
        db: sqlite3.Connection,
        issue: dict,
        source: str,
        start: str,
        end: str,
        now: float,
    ) -> None:
        play_id = issue["play_id"]
        snapshot = json.dumps(issue, ensure_ascii=False, sort_keys=True)
        prior = db.execute(
            "SELECT snapshot, github_issue_number, window_end FROM incidents WHERE play_id = ?",
            (play_id,),
        ).fetchone()
        if prior is not None and end < prior["window_end"]:
            return
        db.execute(
            """
            INSERT INTO incidents (play_id, snapshot, window_start, window_end, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (play_id) DO UPDATE SET snapshot = excluded.snapshot,
                window_start = excluded.window_start, window_end = excluded.window_end,
                updated_at = excluded.updated_at
            """,
            (play_id, snapshot, start, end, now),
        )
        if prior is not None and prior["snapshot"] == snapshot:
            return
        payload = {
            "schema_version": 1,
            "source": source,
            "issue": issue,
            "window_start": start,
            "window_end": end,
            "github_issue_number": None
            if prior is None
            else prior["github_issue_number"],
        }
        db.execute(
            "INSERT INTO outbox (id, play_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)",
            (
                str(uuid4()),
                play_id,
                "incident.observed" if prior is None else "incident.updated",
                json.dumps(payload, ensure_ascii=False),
                now,
            ),
        )

    def list_incidents(self) -> list[dict[str, Any]]:
        with self.connection() as db:
            rows = db.execute(
                INCIDENT_SELECT
                + " ORDER BY incidents.updated_at DESC, incidents.play_id"
            )
            return [self._incident(row) for row in rows]

    def get_incident(self, play_id: str) -> dict[str, Any] | None:
        with self.connection() as db:
            row = db.execute(
                INCIDENT_SELECT + " WHERE incidents.play_id = ?", (play_id,)
            ).fetchone()
        return self._incident(row) if row is not None else None

    @staticmethod
    def _incident(row: sqlite3.Row) -> dict[str, Any]:
        incident = {
            "issue": json.loads(row["snapshot"]),
            "github_issue_number": row["github_issue_number"],
            "window_start": row["window_start"],
            "window_end": row["window_end"],
        }
        if row["analysis"] is not None and row["github_issue_number"] is None:
            incident["analysis"] = json.loads(row["analysis"])
        if row["publication_state"] is not None:
            incident["publication"] = {
                "state": row["publication_state"],
                "reason": row["reason"],
                "notification_state": row["notification_state"],
                "notification_error": row["notification_error"],
            }
        return incident

    def save_incident_analysis(self, play_id: str, result: dict[str, Any]) -> None:
        with self.transaction() as db:
            db.execute(
                """
                INSERT INTO incident_analysis (play_id, result) VALUES (?, ?)
                ON CONFLICT (play_id) DO UPDATE SET result = excluded.result
                WHERE json_extract(incident_analysis.result, '$.state') = 'retry'
                """,
                (play_id, json.dumps(result, ensure_ascii=False)),
            )

    def link_issue(self, play_id: str, github_issue_number: int) -> None:
        with self.transaction() as db:
            self._link_issue(db, play_id, github_issue_number)

    @staticmethod
    def _link_issue(
        db: sqlite3.Connection, play_id: str, github_issue_number: int
    ) -> None:
        row = db.execute(
            "SELECT github_issue_number FROM incidents WHERE play_id = ?",
            (play_id,),
        ).fetchone()
        if row is None:
            raise ValueError("unknown_play_issue")
        if row["github_issue_number"] not in (None, github_issue_number):
            raise ValueError("github_issue_already_linked")
        db.execute(
            "UPDATE incidents SET github_issue_number = ? WHERE play_id = ?",
            (github_issue_number, play_id),
        )

    def pending_events(self, limit: int) -> list[dict[str, Any]]:
        with self.connection() as db:
            rows = db.execute(
                "SELECT id, kind, payload FROM outbox WHERE redis_id IS NULL ORDER BY created_at, rowid LIMIT ?",
                (limit,),
            )
            return [dict(row) for row in rows]

    def record_published(self, event_id: str, redis_id: str) -> bool:
        with self.transaction() as db:
            updated = db.execute(
                """
                UPDATE outbox SET redis_id = ?, published_at = ?, last_error = NULL
                WHERE id = ? AND redis_id IS NULL
                """,
                (redis_id, self.clock(), event_id),
            )
            return updated.rowcount == 1

    def record_publish_error(self, event_id: str, error: str) -> None:
        with self.transaction() as db:
            db.execute(
                "UPDATE outbox SET last_error = ? WHERE id = ? AND redis_id IS NULL",
                (error, event_id),
            )

    def health(self) -> dict[str, Any]:
        with self.connection() as db, db:
            db.execute("BEGIN")
            last_success = db.execute(
                f"SELECT {RUN_FIELDS} FROM runs WHERE state = 'succeeded' ORDER BY finished_at DESC LIMIT 1"
            ).fetchone()
            last_play_success = db.execute(
                "SELECT MAX(finished_at) FROM runs WHERE state = 'succeeded' AND source = 'play'"
            ).fetchone()[0]
            last_run = db.execute(
                f"SELECT {RUN_FIELDS} FROM runs ORDER BY requested_at DESC, rowid DESC LIMIT 1"
            ).fetchone()
            pending = db.execute(
                "SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM outbox WHERE redis_id IS NULL"
            ).fetchone()
            failure = db.execute(
                """
                SELECT last_error FROM outbox WHERE redis_id IS NULL AND last_error IS NOT NULL
                ORDER BY created_at, rowid LIMIT 1
                """
            ).fetchone()
            return {
                "collection_enabled": self._config(db)["collection_enabled"],
                "last_successful_collection": None
                if last_success is None
                else dict(last_success),
                "last_play_success_at": last_play_success,
                "last_run": None if last_run is None else dict(last_run),
                "pending_events": pending["count"],
                "oldest_pending_at": pending["oldest"],
                "publish_error": None if failure is None else failure["last_error"],
            }
