import json
from datetime import UTC, datetime

import httpx2
import pytest
from cryptography.fernet import Fernet

from byeolmuri_ops.integrations import (
    GitHubAppConfig,
    IntegrationError,
    Integrations,
    UnconfirmedDelivery,
)
from byeolmuri_ops.publication import preview_policy, publish_issues
from byeolmuri_ops.publication_store import IssuePublications, PublicationPolicy
from byeolmuri_ops.store import Store

NOW = datetime(2026, 11, 24, 2, 15, tzinfo=UTC).timestamp()
START = "2026-11-23T02:00:00+00:00"
END = "2026-11-24T02:00:00+00:00"


@pytest.fixture
def store(tmp_path):
    store = Store(tmp_path / "ops.sqlite3", clock=lambda: NOW)
    store.initialize()
    return store


def observe(store, suffix, *, users=3, analysis=None, source="play"):
    play_id = f"apps/com.byeolmuri.app/{suffix}"
    store.request_run("manual", suffix)
    run = store.claim_run(source)
    store.save_collection(
        run,
        [
            {
                "play_id": play_id,
                "error_type": "CRASH",
                "cause": "SIGSEGV",
                "location": f"ExampleCrashFunction{suffix}",
                "report_count": users + 2,
                "affected_users": users,
                "version_code": 14,
                "last_report_at": "2026-11-24T01:00:00Z",
                "issue_url": "https://play.google.com/console/example",
            }
        ],
        START,
        END,
    )
    store.save_incident_analysis(
        play_id,
        analysis
        or {
            "state": "draft",
            "draft": {"title": f"Crash {suffix}", "body": "재현 조건 확인 필요"},
        },
    )
    return play_id


class Destinations:
    def __init__(self):
        self.issues = []
        self.notifications = []
        self.lost_github_response = False
        self.discord_rejected = False
        self.discord_uncertain = False

    def list_github_issues(self):
        return self.issues.copy()

    def create_github_issue(self, title, body):
        number = 600 + len(self.issues)
        self.issues.append({"number": number, "title": title, "body": body})
        if self.lost_github_response:
            raise UnconfirmedDelivery(502, "github_issue_unconfirmed")
        return number

    def send_issue_alert(self, issue_number, reports, users):
        if self.discord_rejected:
            raise IntegrationError(502, "discord_issue_http_429")
        self.notifications.append((issue_number, reports, users))
        if self.discord_uncertain:
            raise UnconfirmedDelivery(502, "discord_issue_unconfirmed")
        return f"{800 + len(self.notifications)}"


def test_policy_limits_new_issues_and_keeps_link_candidates(store):
    high = observe(store, "high", users=9)
    medium = observe(store, "medium", users=4)
    capped = observe(store, "capped", users=3)
    small = observe(store, "small", users=1)
    fixture = observe(store, "fixture", users=50, source="fixture")
    review = observe(
        store, "known", users=20, analysis={"state": "review", "candidates": [568]}
    )
    dest = Destinations()

    publish_issues(store, dest)
    assert [issue["title"] for issue in dest.issues] == ["Crash high", "Crash medium"]
    assert dest.notifications == [(600, 11, 9), (601, 6, 4)]
    assert store.get_incident(high)["github_issue_number"] == 600
    assert store.get_incident(medium)["github_issue_number"] == 601
    assert (
        store.get_incident(capped)["publication"]["reason"] == "publication_daily_limit"
    )
    assert (
        store.get_incident(small)["publication"]["reason"] == "publication_low_impact"
    )
    assert (
        store.get_incident(fixture)["publication"]["reason"] == "publication_non_play"
    )
    assert (
        store.get_incident(review)["publication"]["reason"]
        == "publication_existing_candidate"
    )
    publish_issues(store, dest)
    assert len(dest.issues) == len(dest.notifications) == 2


def test_two_distinct_users_qualify_even_when_one_user_has_multiple_reports(store):
    repeated = observe(store, "repeated", users=1)
    distinct = observe(store, "distinct", users=2)
    dest = Destinations()

    publish_issues(store, dest)

    assert (
        store.get_incident(repeated)["publication"]["reason"]
        == "publication_low_impact"
    )
    assert store.get_incident(distinct)["github_issue_number"] == 600
    assert dest.notifications == [(600, 4, 2)]


def test_recovers_lost_github_create_response_without_creating_twice(store):
    play_id = observe(store, "lost")
    dest = Destinations()
    dest.lost_github_response = True
    publish_issues(store, dest)
    assert len(dest.issues) == 1 and dest.notifications == []
    assert store.get_incident(play_id)["publication"]["state"] == "uncertain"

    publish_issues(store, dest)
    assert len(dest.issues) == 1
    assert store.get_incident(play_id)["github_issue_number"] == 600
    assert dest.notifications == [(600, 5, 3)]


def test_exact_marker_links_existing_issue_without_new_issue_notification(store):
    play_id = observe(store, "exact")
    dest = Destinations()
    dest.issues.append(
        {
            "number": 568,
            "title": "기존 건",
            "body": f"<!-- byeolmuri-ops:v1 play_id={play_id} -->",
        }
    )
    publish_issues(store, dest)
    assert store.get_incident(play_id)["github_issue_number"] == 568
    assert len(dest.issues) == 1 and dest.notifications == []


def test_discord_only_retry_and_unknown_delivery_stays_unconfirmed(store):
    play_id = observe(store, "notify")
    dest = Destinations()
    dest.discord_rejected = True
    publish_issues(store, dest)
    assert len(dest.issues) == 1
    assert store.get_incident(play_id)["publication"]["notification_state"] == "pending"

    dest.discord_rejected = False
    dest.discord_uncertain = True
    publish_issues(store, dest)
    publish_issues(store, dest)
    assert len(dest.issues) == len(dest.notifications) == 1
    assert (
        store.get_incident(play_id)["publication"]["notification_state"] == "uncertain"
    )


def test_pending_discord_alert_recovers_without_reading_or_creating_github_again(store):
    play_id = observe(store, "discord-retry")
    dest = Destinations()
    dest.discord_rejected = True
    publish_issues(store, dest)
    dest.discord_rejected = False

    def unexpected_github_read():
        pytest.fail("Discord retry should work without a GitHub request")

    dest.list_github_issues = unexpected_github_read
    publish_issues(store, dest)
    publish_issues(store, dest)
    assert len(dest.issues) == len(dest.notifications) == 1
    assert store.get_incident(play_id)["publication"]["notification_state"] == "sent"


def test_restarts_after_github_accepts_but_before_local_commit(store):
    play_id = observe(store, "process-killed")
    dest = Destinations()
    create = dest.create_github_issue

    def interrupted(title, body):
        create(title, body)
        raise SystemExit(3)

    dest.create_github_issue = interrupted
    with pytest.raises(SystemExit):
        publish_issues(store, dest)
    assert store.get_incident(play_id)["publication"]["state"] == "creating"
    publish_issues(store, dest)
    assert len(dest.issues) == len(dest.notifications) == 1


def test_github_and_discord_write_contracts(store, tmp_path, google_test_key):
    play_id = observe(store, "http-contract")
    key_path = tmp_path / "fixture.pem"
    key_path.write_bytes(google_test_key.as_pem(private=True))
    discord_cipher = Fernet(Fernet.generate_key())
    webhook = "https://discord.com/api/webhooks/111111111111111111/test-webhook-token"
    store.set_discord_webhook(
        discord_cipher.encrypt(webhook.encode()), "테스트", "fixture"
    )
    creation_count = 0
    discord_attempts = 0
    repository = "/repos/mornye-minor-gallery/PetAI"

    def transport(request):
        nonlocal creation_count, discord_attempts
        if request.url.path == repository + "/installation":
            return httpx2.Response(200, json={"id": 42})
        if request.url.path == "/app/installations/42/access_tokens":
            payload = json.loads(request.content)
            permission = payload["permissions"]["issues"]
            assert payload["repositories"] == ["PetAI"]
            return httpx2.Response(
                201,
                json={
                    "token": permission + "-token",
                    "permissions": {"issues": permission},
                },
            )
        if request.url.path == repository + "/issues":
            if request.method == "GET":
                assert request.headers["authorization"] == "Bearer read-token"
                return httpx2.Response(200, json=[])
            assert request.method == "POST"
            assert request.headers["authorization"] == "Bearer write-token"
            content = json.loads(request.content)
            assert (
                content["body"].splitlines()[0]
                == f"<!-- byeolmuri-ops:v1 play_id={play_id} -->"
            )
            assert "발생 5건 · 영향 사용자 추정 3명" in content["body"]
            creation_count += 1
            return httpx2.Response(201, json={"number": 600})
        assert request.url.host == "discord.com" and request.method == "POST"
        assert request.url.params["wait"] == "true"
        notification = json.loads(request.content)
        assert notification["allowed_mentions"] == {"parse": []}
        assert (
            "https://github.com/mornye-minor-gallery/PetAI/issues/600"
            in notification["content"]
        )
        assert store.get_incident(play_id)["github_issue_number"] == 600
        discord_attempts += 1
        if discord_attempts == 1:
            return httpx2.Response(429, json={"retry_after": 1})
        return httpx2.Response(200, json={"id": "99"})

    integrations = Integrations(
        store,
        github=GitHubAppConfig("fixture", key_path),
        discord_cipher=discord_cipher,
        transport=httpx2.MockTransport(transport),
    )
    assert publish_issues(store, integrations)["alerts_pending"] == 1
    assert publish_issues(store, integrations)["alerts_sent"] == 1
    assert creation_count == 1 and discord_attempts == 2


def test_policy_preview_and_worker_follow_saved_settings(store):
    low = observe(store, "small", users=2)
    high = observe(store, "large", users=6)
    capped = observe(store, "another", users=5)
    dest = Destinations()
    paused = PublicationPolicy(enabled=False, min_users=3, daily_limit=1)
    active = PublicationPolicy(enabled=True, min_users=3, daily_limit=1)

    assert preview_policy(store, paused) == {"eligible": 2, "available_slots": 0}
    assert preview_policy(store, active) == {"eligible": 2, "available_slots": 1}
    assert all("publication" not in store.get_incident(x) for x in (low, high, capped))
    IssuePublications(store).save_policy(paused, "operator")
    publish_issues(store, dest)
    assert dest.issues == dest.notifications == []
    assert store.get_incident(high)["publication"]["reason"] == "publication_disabled"

    IssuePublications(store).save_policy(active, "operator")
    publish_issues(store, dest)
    assert [issue["title"] for issue in dest.issues] == ["Crash large"]
    assert store.get_incident(low)["publication"]["reason"] == "publication_low_impact"
    assert (
        store.get_incident(capped)["publication"]["reason"] == "publication_daily_limit"
    )
    assert preview_policy(store, active) == {"eligible": 1, "available_slots": 0}
