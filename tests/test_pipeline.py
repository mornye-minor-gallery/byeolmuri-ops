import json
from pathlib import Path

import pytest
from redis.exceptions import ConnectionError

from byeolmuri_ops.collector import FixtureSource, collect_once
from byeolmuri_ops.store import LeaseLost, Store
from byeolmuri_ops.stream import publish_pending

FIXTURE = Path(__file__).parents[1] / "fixtures/play-568.json"
PLAY_ID = "apps/com.byeolmuri.app/synthetic-568"


@pytest.fixture
def store(tmp_path):
    store = Store(tmp_path / "ops.sqlite3")
    store.initialize()
    return store


def test_same_play_issue_can_be_linked_and_collected_twice(store):
    for key in ("first", "second"):
        run = store.request_run("manual", key)
        assert collect_once(store, FixtureSource(FIXTURE))["id"] == run["id"]

    store.link_issue(PLAY_ID, 568)
    store.link_issue(PLAY_ID, 568)
    [incident] = store.list_incidents()
    assert incident["github_issue_number"] == 568
    assert incident["issue"]["play_id"] == PLAY_ID
    [event] = store.pending_events(10)
    assert event["kind"] == "incident.observed"
    assert json.loads(event["payload"])["issue"]["affected_users"] == 6


def test_changed_counts_emit_update_and_keep_issue_link(store, tmp_path):
    store.request_run("manual", "first")
    collect_once(store, FixtureSource(FIXTURE))
    store.link_issue(PLAY_ID, 568)
    raw = json.loads(FIXTURE.read_text())
    raw["errorIssues"][0].update(distinctUsers="7", errorReportCount="9")
    changed = tmp_path / "changed.json"
    changed.write_text(json.dumps(raw))

    store.request_run("manual", "second")
    collect_once(store, FixtureSource(changed))

    first, update = store.pending_events(10)
    assert first["id"] != update["id"]
    assert update["kind"] == "incident.updated"
    payload = json.loads(update["payload"])
    assert payload["issue"]["affected_users"] == 7
    assert payload["github_issue_number"] == 568


def test_failed_page_leaves_no_partial_snapshot(store):
    class InterruptedSource(FixtureSource):
        def pages(self, start, end):
            yield from super().pages(start, end)
            raise RuntimeError("interrupted")

    run = store.request_run("manual", "partial")
    with pytest.raises(RuntimeError, match="interrupted"):
        collect_once(store, InterruptedSource(FIXTURE))

    assert store.get_run(run["id"])["state"] == "failed"
    assert store.pending_events(10) == []
    assert store.health()["last_successful_collection"] is None


def test_only_one_collection_can_run_and_expired_lease_can_be_reclaimed(tmp_path):
    now = [100.0]
    store = Store(tmp_path / "ops.sqlite3", clock=lambda: now[0])
    store.initialize()
    run = store.request_run("manual", "interrupted")
    first = store.claim_run("fixture")

    store.request_run("timer", "bucket")
    assert store.claim_run("fixture") is None
    now[0] += 121
    reclaimed = store.claim_run("fixture")
    assert reclaimed.id == first.id == run["id"]
    assert reclaimed.token != first.token
    with pytest.raises(LeaseLost):
        store.heartbeat(first)


def test_redis_failure_leaves_event_pending_for_same_id(store):
    class Stream:
        def __init__(self):
            self.attempts = []

        def xadd(self, stream, fields):
            self.attempts.append((stream, fields))
            if len(self.attempts) == 1:
                raise ConnectionError("unavailable")
            return "123-0"

    store.request_run("manual", "first")
    collect_once(store, FixtureSource(FIXTURE))
    stream = Stream()

    with pytest.raises(ConnectionError):
        publish_pending(store, stream, "test:incidents")
    assert len(store.pending_events(10)) == 1

    assert publish_pending(store, stream, "test:incidents") == 1
    assert stream.attempts[0] == stream.attempts[1]
    assert store.pending_events(10) == []


def test_timer_uses_pending_manual_run_and_skips_paused_collection(store):
    manual = store.request_run("manual", "existing")
    assert store.schedule_run("bucket") is None
    assert collect_once(store, FixtureSource(FIXTURE))["id"] == manual["id"]

    store.update_config({"collection_enabled": False})
    assert store.schedule_run("paused") is None
    store.update_config({"collection_enabled": True})
    scheduled = store.schedule_run("next")
    assert scheduled["requested_by"] == "timer"
    assert collect_once(store, FixtureSource(FIXTURE))["id"] == scheduled["id"]
    assert store.schedule_run("next")["id"] == scheduled["id"]
    assert collect_once(store, FixtureSource(FIXTURE)) is None
