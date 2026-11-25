from byeolmuri_ops.store import Store


def test_request_is_persisted_and_idempotent(operator_client):
    client = operator_client
    assert client.post("/runs").status_code == 422
    first = client.post("/runs", headers={"Idempotency-Key": "check-568"})
    second = client.post("/runs", headers={"Idempotency-Key": "check-568"})

    assert first.status_code == second.status_code == 202
    assert first.json()["id"] == second.json()["id"]
    run = client.get(first.headers["Location"]).json()
    assert run["state"] == "queued"
    assert "lease_token" not in run
    assert client.get("/runs/missing").status_code == 404


def test_config_validation_and_health_show_missing_services(operator_client):
    client = operator_client
    assert client.get("/config").json()["lookback_hours"] == 24
    assert client.patch("/config", json={"lookback_hours": 0}).status_code == 422
    assert client.patch("/config", json={"lookback_hours": None}).status_code == 422
    assert client.patch("/config", json={"extra_field": 1}).status_code == 422
    res = client.patch(
        "/config", json={"collection_enabled": False, "lookback_hours": 12}
    )
    assert res.status_code == 200
    assert res.json() == {"collection_enabled": False, "lookback_hours": 12}
    health = client.get("/health")
    assert health.status_code == 503
    assert health.json()["redis"] == "unconfigured"
    assert health.json()["last_successful_collection"] is None


def test_unsupported_manual_command_cannot_queue_a_collection(operator_client):
    headers = {"Idempotency-Key": "invalid-kind"}
    response = operator_client.post("/runs", json={"kind": "retry"}, headers=headers)
    assert response.status_code == 422

    valid = operator_client.post("/runs", json={"kind": "collect"}, headers=headers)
    assert valid.status_code == 202


def test_dashboard_reads_require_an_operator(browser):
    for path in (
        "health",
        "config",
        "runs",
        "incidents",
        "observations",
        "issue-policy",
    ):
        response = browser.get(f"/ops/api/{path}")
        assert response.status_code == 401
        assert response.json()["detail"] == "operator_login_required"
        assert response.headers["Cache-Control"] == "no-store"


def test_dashboard_reads_actual_collection_and_retains_degraded_status(
    operator_client, tmp_path
):
    client = operator_client
    store = Store(tmp_path / "ops.sqlite3")
    assert client.get("/ops/api/incidents").json() == []
    completed = store.request_run("manual", "first")
    claimed = store.claim_run("play")
    assert claimed is not None and claimed.id == completed["id"]
    start, end = "2026-11-23T00:00:00+00:00", "2026-11-24T00:00:00+00:00"
    issue = {"play_id": "apps/com.example.app/errorIssues/test", "report_count": 3}
    store.save_collection(claimed, [issue], start, end)
    store.link_issue(issue["play_id"], 123)
    queued = store.schedule_run("next")
    assert queued is not None

    status = client.get("/ops/api/health")
    assert status.status_code == 200
    assert status.json()["status"] == "degraded"
    assert status.json()["last_successful_collection"]["id"] == completed["id"]
    assert status.json()["pending_events"] == 1
    assert client.get("/health").status_code == 503
    assert client.get("/ops/api/config").json() == {
        "collection_enabled": True,
        "lookback_hours": 24,
    }
    history = client.get("/ops/api/runs").json()
    assert [(run["id"], run["state"]) for run in history] == [
        (queued["id"], "queued"),
        (completed["id"], "succeeded"),
    ]
    assert client.get("/ops/api/incidents").json() == [
        {
            "issue": issue,
            "github_issue_number": 123,
            "window_start": start,
            "window_end": end,
        }
    ]
    assert (
        client.patch("/ops/api/config", json={"collection_enabled": False}).status_code
        == 405
    )
    assert client.post("/ops/api/runs").status_code == 405


def test_publication_policy_requires_operator_and_same_origin(operator_client):
    path = "/ops/api/issue-policy"
    payload = {"enabled": False, "min_users": 4, "daily_limit": 1}
    assert operator_client.get(path).json()["policy"] == {
        "enabled": True,
        "min_users": 2,
        "daily_limit": 2,
    }
    assert (
        operator_client.put(
            path, json=payload, headers={"Origin": "https://outside.example"}
        ).status_code
        == 403
    )
    assert operator_client.put(path, json=payload | {"min_users": 0}).status_code == 422
    assert operator_client.put(path, json=payload | {"enabled": 0}).status_code == 422
    assert operator_client.post(path + "/preview", json=payload).json() == {
        "eligible": 0,
        "available_slots": 0,
    }
    saved = operator_client.put(path, json=payload)
    assert saved.status_code == 200
    assert saved.json()["policy"] == payload
    assert operator_client.get(path).json() == saved.json()


def test_dashboard_observations_track_only_the_latest_play_result(
    operator_client, tmp_path
):
    store = Store(tmp_path / "ops.sqlite3")
    path = "/ops/api/observations"
    window = ("2026-11-23T00:00:00+00:00", "2026-11-24T00:00:00+00:00")
    play_id = "apps/com.byeolmuri.app/errorIssues/observed"
    crash = {
        "play_id": play_id,
        "error_type": "CRASH",
        "report_count": 4,
        "affected_users": 2,
    }
    assert operator_client.get(path).json() == {"run": None, "incidents": None}

    store.request_run("manual", "first")
    store.save_collection(store.claim_run("play"), [crash], *window)
    store.link_issue(play_id, 568)

    store.request_run("manual", "fixture")
    store.save_collection(
        store.claim_run("fixture"), [crash | {"report_count": 99}], *window
    )
    snapshot = operator_client.get(path).json()
    assert snapshot["run"]["source"] == "play"
    assert snapshot["incidents"][0]["github_issue_number"] == 568
    assert snapshot["incidents"][0]["issue"]["report_count"] == 4

    store.request_run("manual", "second")
    store.save_collection(store.claim_run("play"), [], *window)
    assert operator_client.get(path).json()["incidents"] == []
    assert (
        operator_client.get("/ops/api/incidents").json()[0]["issue"]["report_count"]
        == 99
    )


def test_legacy_play_collection_does_not_read_as_zero(operator_client, tmp_path):
    store = Store(tmp_path / "ops.sqlite3")
    run = store.request_run("manual", "before-dashboard")
    with store.transaction() as db:
        db.execute(
            """UPDATE runs SET source = 'play', state = 'succeeded', finished_at = 10,
                window_start = '2026-11-23T00:00:00+00:00',
                window_end = '2026-11-24T00:00:00+00:00', issue_count = 1 WHERE id = ?""",
            (run["id"],),
        )
    response = operator_client.get("/ops/api/observations").json()
    assert response["run"]["id"] == run["id"]
    assert response["incidents"] is None
