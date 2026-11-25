import json

import httpx2
import pytest
from conftest import ORIGIN
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from joserfc import jwt

from byeolmuri_ops.api import create_app
from byeolmuri_ops.integrations import GitHubAppConfig, Integrations
from byeolmuri_ops.store import Store

WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/mock-secret-token"
REPO = "mornye-minor-gallery/PetAI"
API = "/ops/api/integrations"


@pytest.fixture
def connections(tmp_path, login_config, fake_google, google_test_key):
    store = Store(tmp_path / "ops.sqlite3")
    key_file = tmp_path / "app-key.pem"
    key_file.write_bytes(google_test_key.as_pem(private=True))
    calls = []
    flags = {"discord_status": 200, "issues_permission": "write"}

    def remote(request):
        calls.append(request)
        path = request.url.path
        if request.url.host == "discord.com":
            if request.method == "GET":
                return httpx2.Response(
                    flags["discord_status"],
                    json={
                        "type": 1,
                        "id": "123456789012345678",
                        "name": "Crash alerts",
                        "token": "mock-secret-token",
                    },
                )
            assert request.url.params["wait"] == "true"
            assert json.loads(request.content)["allowed_mentions"] == {"parse": []}
            return httpx2.Response(200, json={"id": "123456789012345679"})
        assert request.url.host == "api.github.com"
        bearer = request.headers["authorization"].split(" ", maxsplit=1)[1]
        if path in (
            f"/repos/{REPO}/installation",
            "/app/installations/27/access_tokens",
        ):
            assert jwt.decode(bearer, google_test_key).claims["iss"] == "Iv1.fixture"
            if request.method == "GET":
                return httpx2.Response(200, json={"id": 27})
            assert json.loads(request.content) == {
                "repositories": ["PetAI"],
                "permissions": {"issues": "write"},
            }
            return httpx2.Response(
                201,
                json={
                    "token": "fake-install-token",
                    "permissions": {"issues": flags["issues_permission"]},
                },
            )
        assert path == f"/repos/{REPO}" and bearer == "fake-install-token"
        return httpx2.Response(200, json={"full_name": REPO, "has_issues": True})

    integrations = Integrations(
        store,
        discord_cipher=Fernet(Fernet.generate_key()),
        github=GitHubAppConfig("Iv1.fixture", key_file),
        transport=httpx2.MockTransport(remote),
    )
    app = create_app(store, login=login_config, integrations=integrations)
    with TestClient(
        app, base_url=ORIGIN, follow_redirects=False, headers={"Origin": ORIGIN}
    ) as browser:
        yield browser, store, calls, flags


def login(browser, google):
    assert google.finish(browser, google.start(browser)).status_code == 303


def test_dashboard_serves_assets_and_guards_connections(connections):
    browser, _, calls, _ = connections
    page = browser.get("/ops/")
    assert page.status_code == 200
    assert "웹훅" in page.text
    assert 'src="./dashboard/dashboard.js"' in page.text
    assert browser.get("/ops/theme.js").status_code == 200
    assert browser.get("/ops/ops.css").status_code == 200
    assert browser.get(API).status_code == 401
    assert (
        browser.put(f"{API}/discord", json={"webhook_url": WEBHOOK}).status_code == 401
    )
    assert calls == []


def test_discord_registration_encrypts_url_and_sends_only_on_test(
    connections, fake_google, caplog
):
    browser, store, calls, _ = connections
    login(browser, fake_google)
    caplog.set_level("INFO", logger="httpx2")
    reply = browser.put(f"{API}/discord", json={"webhook_url": WEBHOOK})
    assert reply.json()["name"] == "Crash alerts" and reply.status_code == 200
    assert [call.method for call in calls] == ["GET"]
    with store.connection() as db:
        saved = db.execute(
            "SELECT webhook_url_encrypted, updated_by FROM discord_webhook"
        ).fetchone()
    assert b"mock-secret-token" not in saved[0] and saved[1] == "fixture-google-subject"
    assert WEBHOOK not in browser.get(API).text
    reply = browser.post(f"{API}/discord/test")
    assert reply.json() == {"state": "sent"}
    assert [call.method for call in calls] == ["GET", "POST"]
    assert "mock-secret-token" not in caplog.text


def test_discord_rejects_foreign_url_and_failed_rotation_keeps_previous(
    connections, fake_google
):
    browser, _, calls, flags = connections
    login(browser, fake_google)
    invalid = "https://discord.com@127.0.0.1/api/webhooks/123456789012345678/mock-secret-token"
    reply = browser.put(f"{API}/discord", json={"webhook_url": invalid})
    assert (
        reply.status_code == 422 and "mock-secret-token" not in reply.text and not calls
    )
    assert (
        browser.put(f"{API}/discord", json={"webhook_url": WEBHOOK}).status_code == 200
    )
    flags["discord_status"] = 404
    assert (
        browser.put(
            f"{API}/discord", json={"webhook_url": WEBHOOK + "-new"}
        ).status_code
        == 422
    )
    assert browser.get(API).json()["discord"]["name"] == "Crash alerts"
    assert browser.post(f"{API}/discord/test").status_code == 200
    assert str(calls[-1].url).removesuffix("?wait=true") == WEBHOOK


def test_discord_write_requires_matching_origin(connections, fake_google):
    browser, _, calls, _ = connections
    login(browser, fake_google)
    reply = browser.put(
        f"{API}/discord",
        json={"webhook_url": WEBHOOK},
        headers={"Origin": "https://outside.example"},
    )
    assert reply.status_code == 403 and not calls


def test_github_connection_checks_installation_write_scope_without_posting_issue(
    connections, fake_google
):
    browser, _, calls, flags = connections
    login(browser, fake_google)
    assert browser.get(API).json()["github"]["state"] == "configured"
    reply = browser.post(f"{API}/github/check")
    assert reply.json() == {"state": "ready", "repository": REPO}
    assert len(calls) == 3 and "fake-install-token" not in reply.text
    flags["issues_permission"] = "read"
    assert browser.post(f"{API}/github/check").status_code == 422
