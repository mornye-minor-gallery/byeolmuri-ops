from datetime import UTC, datetime

import pytest
from google.auth.exceptions import DefaultCredentialsError
from requests import HTTPError, Response

from byeolmuri_ops import collector
from byeolmuri_ops.collector import PLAY_SCOPE, PlayHttpError, PlaySource
from byeolmuri_ops.store import Store

CONNECTION = "/ops/api/integrations/play"
PACKAGE = "com.byeolmuri.app"


def test_live_adapter_uses_read_scope_and_preserves_interval_between_pages(monkeypatch):
    calls = []

    class Session:
        def __init__(self, credentials, refresh_timeout):
            assert credentials == "synthetic"
            assert refresh_timeout > 0

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def get(self, url, params, timeout):
            assert timeout > 0
            calls.append((url, params.copy()))
            return self

        def raise_for_status(self):
            pass

        def json(self):
            return {"nextPageToken": "second"} if len(calls) == 1 else {}

    def credentials(scopes):
        assert scopes == [PLAY_SCOPE]
        return "synthetic", None

    monkeypatch.setattr(collector.google.auth, "default", credentials)
    monkeypatch.setattr(collector, "AuthorizedSession", Session)
    start = datetime(2026, 11, 22, 12, tzinfo=UTC)
    end = datetime(2026, 11, 23, 12, tzinfo=UTC)
    assert list(PlaySource("com.byeolmuri.app").pages(start, end)) == [
        {"nextPageToken": "second"},
        {},
    ]
    assert calls[0][0].endswith("/apps/com.byeolmuri.app/errorIssues:search")
    assert calls[0][1] == {
        "pageSize": 100,
        "interval.startTime.year": 2026,
        "interval.startTime.month": 11,
        "interval.startTime.day": 22,
        "interval.startTime.hours": 12,
        "interval.endTime.year": 2026,
        "interval.endTime.month": 11,
        "interval.endTime.day": 23,
        "interval.endTime.hours": 12,
    }
    assert calls[1] == (calls[0][0], calls[0][1] | {"pageToken": "second"})


def test_live_adapter_reports_status_without_external_response_text(monkeypatch):
    class Session:
        status_code = 403

        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def get(self, *args, **kwargs):
            return self

        def raise_for_status(self):
            raise HTTPError("sensitive external response")

    monkeypatch.setattr(
        collector.google.auth, "default", lambda **kwargs: ("synthetic", None)
    )
    monkeypatch.setattr(collector, "AuthorizedSession", Session)
    now = datetime.now(UTC)
    with pytest.raises(PlayHttpError, match="^play_http_403$"):
        next(PlaySource("com.byeolmuri.app").pages(now, now))


def test_play_connection_requires_an_operator(browser, monkeypatch):
    def unexpected_credentials(**kwargs):
        pytest.fail("unauthenticated request contacted Google")

    monkeypatch.setattr(collector.google.auth, "default", unexpected_credentials)
    assert browser.get(CONNECTION).status_code == 401
    assert browser.post(f"{CONNECTION}/check").status_code == 401


def test_play_connection_reads_one_page_and_leaves_collection_history_intact(
    operator_client, tmp_path, monkeypatch
):
    calls = []

    class Session:
        def __init__(self, credentials, **kwargs):
            assert credentials == "synthetic"

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def get(self, url, params, timeout):
            calls.append((url, params.copy()))
            response = Response()
            response.status_code = 200
            response._content = b'{"nextPageToken":"fixture-next-page"}'
            return response

    def credentials(scopes):
        assert scopes == [PLAY_SCOPE]
        return "synthetic", None

    monkeypatch.setattr(collector.google.auth, "default", credentials)
    monkeypatch.setattr(collector, "AuthorizedSession", Session)
    store = Store(tmp_path / "ops.sqlite3")
    store.request_run("test", "previous-play-run")
    run = store.claim_run("play")
    assert run is not None
    previous = store.save_collection(run, [], "2026-11-22T00:00Z", "2026-11-23T00:00Z")
    status = operator_client.get(CONNECTION)
    assert status.status_code == 200
    assert status.json() == {
        "package_name": PACKAGE,
        "last_play_success_at": previous["finished_at"],
    }
    assert calls == []

    reply = operator_client.post(f"{CONNECTION}/check")
    assert reply.status_code == 200
    assert reply.json() == {"state": "ready", "package_name": PACKAGE}
    assert calls == [(f"{collector.PLAY_BASE}/apps/{PACKAGE}/errorIssues:search", {"pageSize": 1})]
    assert operator_client.get(CONNECTION).json() == status.json()
    assert store.health()["last_run"]["id"] == previous["id"]
    assert store.list_incidents() == [] and store.pending_events(10) == []


def test_play_connection_reports_missing_credentials_without_exposing_details(
    operator_client, monkeypatch
):
    def missing_credentials(**kwargs):
        raise DefaultCredentialsError("internal credential path")

    monkeypatch.setattr(collector.google.auth, "default", missing_credentials)
    reply = operator_client.post(f"{CONNECTION}/check")
    assert reply.status_code == 503
    assert reply.json() == {"detail": "play_credentials_unavailable"}


@pytest.mark.parametrize("status", [401, 403, 404])
def test_play_denial_is_distinct_from_an_expired_operator_session(
    operator_client, monkeypatch, status
):
    def denied(self):
        raise PlayHttpError(status)

    monkeypatch.setattr(PlaySource, "check_access", denied, raising=False)
    reply = operator_client.post(f"{CONNECTION}/check")
    assert reply.status_code == 422
    assert reply.json() == {"detail": f"play_http_{status}"}
