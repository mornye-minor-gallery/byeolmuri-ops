import sqlite3
from dataclasses import asdict, dataclass

from .store import Store


@dataclass(frozen=True)
class PublicationPolicy:
    enabled: bool = True
    min_users: int = 2
    daily_limit: int = 2


def _policy_record(row: sqlite3.Row | None) -> dict:
    if row is None:
        return {"policy": asdict(PublicationPolicy()), "updated_at": None}
    return {
        "policy": {
            "enabled": bool(row["enabled"]),
            "min_users": row["min_users"],
            "daily_limit": row["daily_limit"],
        },
        "updated_at": row["updated_at"],
    }


class IssuePublications:
    def __init__(self, store: Store):
        self.store = store

    def get_policy(self) -> dict:
        with self.store.connection() as db:
            return _policy_record(
                db.execute(
                    "SELECT enabled, min_users, daily_limit, updated_at FROM publication_policy WHERE id = 1"
                ).fetchone()
            )

    def save_policy(self, policy: PublicationPolicy, subject: str) -> dict:
        with self.store.transaction() as db:
            row = db.execute(
                """
                INSERT INTO publication_policy (id, enabled, min_users, daily_limit, updated_at, updated_by)
                VALUES (1, ?, ?, ?, ?, ?)
                ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled,
                    min_users = excluded.min_users, daily_limit = excluded.daily_limit,
                    updated_at = excluded.updated_at, updated_by = excluded.updated_by
                RETURNING enabled, min_users, daily_limit, updated_at
                """,
                (
                    policy.enabled,
                    policy.min_users,
                    policy.daily_limit,
                    self.store.clock(),
                    subject,
                ),
            ).fetchone()
            return _policy_record(row)

    def _used_slots(self, db: sqlite3.Connection) -> int:
        return db.execute(
            """
            SELECT COUNT(*) FROM issue_publications
            WHERE state IN ('creating', 'uncertain')
               OR (state = 'published' AND published_at > ?)
            """,
            (self.store.clock() - 86400,),
        ).fetchone()[0]

    def available_slots(self, policy: PublicationPolicy) -> int:
        if not policy.enabled:
            return 0
        with self.store.connection() as db:
            return max(0, policy.daily_limit - self._used_slots(db))

    def latest_source(self, play_id: str) -> str | None:
        with self.store.connection() as db:
            row = db.execute(
                """
                SELECT json_extract(payload, '$.source') FROM outbox
                WHERE play_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1
                """,
                (play_id,),
            ).fetchone()
        return row[0] if row else None

    def defer(self, play_id: str, state: str, reason: str) -> None:
        with self.store.transaction() as db:
            db.execute(
                """
                INSERT INTO issue_publications (play_id, state, reason) VALUES (?, ?, ?)
                ON CONFLICT (play_id) DO UPDATE SET state = excluded.state, reason = excluded.reason
                WHERE issue_publications.state IN ('held', 'retry')
                """,
                (play_id, state, reason),
            )

    def reserve(self, play_id: str, reports: int, users: int, daily_limit: int) -> str:
        with self.store.transaction() as db:
            row = db.execute(
                """
                SELECT incidents.github_issue_number, issue_publications.state
                FROM incidents LEFT JOIN issue_publications USING (play_id)
                WHERE incidents.play_id = ?
                """,
                (play_id,),
            ).fetchone()
            if not row or row[0] is not None or row[1] not in (None, "held", "retry"):
                return "busy"
            if self._used_slots(db) >= daily_limit:
                return "daily_limit"
            db.execute(
                """
                INSERT INTO issue_publications (play_id, state, report_count, affected_users)
                VALUES (?, 'creating', ?, ?)
                ON CONFLICT (play_id) DO UPDATE SET state = 'creating', reason = NULL,
                    report_count = excluded.report_count, affected_users = excluded.affected_users
                """,
                (play_id, reports, users),
            )
        return "reserved"

    def fail_creation(self, play_id: str, state: str, reason: str) -> None:
        with self.store.transaction() as db:
            db.execute(
                """
                UPDATE issue_publications SET state = ?, reason = ?
                WHERE play_id = ? AND state IN ('creating', 'uncertain')
                """,
                (state, reason, play_id),
            )

    def confirm(self, play_id: str, number: int) -> bool:
        with self.store.transaction() as db:
            row = db.execute(
                "SELECT state FROM issue_publications WHERE play_id = ?", (play_id,)
            ).fetchone()
            created = bool(row and row["state"] in {"creating", "uncertain"})
            self.store._link_issue(db, play_id, number)
            if created:
                db.execute(
                    """
                    UPDATE issue_publications SET state = 'published', reason = NULL,
                        published_at = ?, notification_state = 'pending'
                    WHERE play_id = ?
                    """,
                    (self.store.clock(), play_id),
                )
            else:
                db.execute(
                    """
                    INSERT INTO issue_publications (play_id, state) VALUES (?, 'linked')
                    ON CONFLICT (play_id) DO UPDATE SET state = 'linked', reason = NULL
                    WHERE issue_publications.state IN ('held', 'retry')
                    """,
                    (play_id,),
                )
        return created

    def pending_alerts(self) -> list[dict]:
        with self.store.transaction() as db:
            # A previous worker can have stopped after sending but before saving
            # the Discord message ID. A webhook cannot look up that unknown ID.
            db.execute(
                """
                UPDATE issue_publications SET notification_state = 'uncertain',
                    notification_error = 'discord_issue_unconfirmed'
                WHERE notification_state = 'sending'
                """
            )
            rows = db.execute(
                """
                SELECT play_id, github_issue_number, report_count, affected_users
                FROM issue_publications JOIN incidents USING (play_id)
                WHERE notification_state = 'pending' ORDER BY published_at, play_id
                LIMIT 10
                """
            )
            return [dict(row) for row in rows]

    def start_alert(self, play_id: str) -> None:
        with self.store.transaction() as db:
            db.execute(
                """
                UPDATE issue_publications SET notification_state = 'sending'
                WHERE play_id = ? AND notification_state = 'pending'
                """,
                (play_id,),
            )

    def finish_alert(
        self,
        play_id: str,
        state: str,
        *,
        message_id: str | None = None,
        error: str | None = None,
    ) -> None:
        with self.store.transaction() as db:
            db.execute(
                """
                UPDATE issue_publications SET notification_state = ?, discord_message_id = ?,
                    notification_error = ? WHERE play_id = ? AND notification_state = 'sending'
                """,
                (state, message_id, error, play_id),
            )
