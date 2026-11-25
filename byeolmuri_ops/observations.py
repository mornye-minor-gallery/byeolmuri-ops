from .store import RUN_FIELDS, Store


def latest_play_observation(store: Store) -> dict:
    with store.connection() as db, db:
        db.execute("BEGIN")
        run = db.execute(
            f"""SELECT {RUN_FIELDS} FROM runs
            WHERE source = 'play' AND state = 'succeeded'
            ORDER BY finished_at DESC, rowid DESC LIMIT 1"""
        ).fetchone()
        if run is None:
            return {"run": None, "incidents": None}
        if not db.execute(
            "SELECT 1 FROM play_snapshot WHERE run_id = ?", (run["id"],)
        ).fetchone():
            return {"run": dict(run), "incidents": None}
        rows = db.execute(
            """
            SELECT observation.value AS snapshot, runs.window_start, runs.window_end,
                   incidents.github_issue_number, incident_analysis.result AS analysis,
                   issue_publications.state AS publication_state, issue_publications.reason,
                   issue_publications.notification_state, issue_publications.notification_error
            FROM play_snapshot JOIN runs ON runs.id = play_snapshot.run_id
            JOIN json_each(play_snapshot.issues) AS observation
            LEFT JOIN incidents ON incidents.play_id = json_extract(observation.value, '$.play_id')
            LEFT JOIN incident_analysis USING (play_id)
            LEFT JOIN issue_publications USING (play_id)
            WHERE play_snapshot.run_id = ?
                AND json_extract(observation.value, '$.error_type') = 'CRASH'
            """,
            (run["id"],),
        )
        return {"run": dict(run), "incidents": [store._incident(row) for row in rows]}
