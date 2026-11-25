from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from byeolmuri_ops import auth
from byeolmuri_ops.api import create_app
from byeolmuri_ops.auth import GoogleLoginConfig
from byeolmuri_ops.store import Store


def test_management_routes_fail_closed_without_login_configuration(tmp_path):
    with TestClient(create_app(Store(tmp_path / "ops.sqlite3"))) as client:
        assert client.get("/health/live").status_code == 200
        assert client.get("/ops/auth/login").status_code == 503
        assert client.get("/health").status_code == 503
        assert (
            client.patch("/config", json={"collection_enabled": False}).status_code
            == 503
        )
        assert (
            client.post("/runs", headers={"Idempotency-Key": "blocked"}).status_code
            == 503
        )


def test_login_issues_protected_session_and_browser_logout_removes_it(
    browser, fake_google
):
    assert browser.get("/config").status_code == 401
    reply = fake_google.finish(browser, fake_google.start(browser))
    assert reply.status_code == 303
    assert reply.headers["location"] == "/ops/"
    cookie = reply.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie
    assert reply.headers["cache-control"] == "no-store"
    assert browser.get("/ops/auth/session").json() == {
        "subject": "fixture-google-subject",
        "email": "fixture-operator@example.com",
    }
    assert browser.get("/config").status_code == 200
    assert browser.post("/ops/auth/logout").status_code == 204
    assert browser.get("/config").status_code == 401


def test_wrong_state_does_not_exchange_the_code(browser, fake_google):
    fake_google.start(browser)
    assert fake_google.finish(browser, "wrong-state").status_code == 400
    assert fake_google.exchanges == 0
    assert browser.get("/config").status_code == 401


def test_successful_callback_cannot_be_reused(browser, fake_google):
    state = fake_google.start(browser)
    assert fake_google.finish(browser, state).status_code == 303
    assert fake_google.finish(browser, state).status_code == 400
    assert fake_google.exchanges == 1


def test_provider_timeout_leaves_management_locked(browser, fake_google):
    fake_google.token_available = False
    reply = fake_google.finish(browser, fake_google.start(browser))
    assert reply.status_code == 503
    assert reply.json() == {"detail": "google_login_unavailable"}
    assert browser.get("/config").status_code == 401


def test_access_token_alone_cannot_sign_in(browser, fake_google):
    fake_google.include_id_token = False
    assert fake_google.finish(browser, fake_google.start(browser)).status_code == 400
    assert browser.get("/config").status_code == 401


def test_session_has_a_fixed_expiry(operator_client, monkeypatch):
    expired_time = auth.time() + auth.SESSION_SECONDS
    monkeypatch.setattr(auth, "time", lambda: expired_time)
    assert operator_client.get("/config").status_code == 401


@pytest.mark.parametrize("claims", [{"aud": "wrong-client"}, {"nonce": "wrong-nonce"}])
def test_oidc_rejects_invalid_token_claims(browser, fake_google, claims):
    fake_google.overrides = claims
    assert fake_google.finish(browser, fake_google.start(browser)).status_code == 400
    assert browser.get("/config").status_code == 401


@pytest.mark.parametrize(
    "claims",
    [
        {"email": "personal@example.com", "hd": None},
        {
            "email": "operator@example.org",
            "hd": "example.org",
        },
        {"email": "teammate@example.com", "hd": None},
    ],
)
def test_verified_google_accounts_can_manage_issue_policy(browser, fake_google, claims):
    fake_google.overrides = claims
    policy = {"enabled": True, "min_users": 3, "daily_limit": 2}
    path = "/ops/api/issue-policy"
    assert browser.put(path, json=policy).status_code == 401
    assert fake_google.finish(browser, fake_google.start(browser)).status_code == 303
    assert browser.get("/ops/auth/session").json()["email"] == claims["email"]
    assert browser.put(path, json=policy).json()["policy"] == policy


@pytest.mark.parametrize(
    "claims", [{"email_verified": False}, {"email": ""}, {"sub": ""}]
)
def test_unverified_google_identity_cannot_get_operator_session(
    browser, fake_google, claims
):
    fake_google.overrides = claims
    assert fake_google.finish(browser, fake_google.start(browser)).status_code == 403
    assert browser.get("/config").status_code == 401


def test_cookie_mutations_require_own_origin(operator_client):
    response = operator_client.patch(
        "/config",
        json={"collection_enabled": False},
        headers={"Origin": "https://outside.example"},
    )
    assert response.status_code == 403
    assert operator_client.get("/config").json()["collection_enabled"] is True
    assert (
        operator_client.post("/ops/auth/logout", headers={"Origin": "null"}).status_code
        == 403
    )
    assert operator_client.get("/ops/auth/session").status_code == 200


def test_login_configuration_rejects_nonlocal_insecure_callback(login_config):
    with pytest.raises(ValueError, match="google_redirect_uri"):
        replace(login_config, redirect_uri="http://remote.example/ops/auth/callback")


def test_incomplete_environment_is_reported_without_secret_values(monkeypatch):
    for key in (
        "BYEOLMURI_GOOGLE_CLIENT_ID",
        "BYEOLMURI_GOOGLE_CLIENT_SECRET",
        "BYEOLMURI_GOOGLE_REDIRECT_URI",
        "BYEOLMURI_SESSION_SECRET",
    ):
        monkeypatch.delenv(key, raising=False)
    assert GoogleLoginConfig.from_env() is None
    monkeypatch.setenv(
        "BYEOLMURI_GOOGLE_CLIENT_SECRET", "fixture-secret-must-not-appear"
    )
    with pytest.raises(ValueError, match="BYEOLMURI_GOOGLE_CLIENT_ID") as error:
        GoogleLoginConfig.from_env()
    assert "fixture-secret-must-not-appear" not in str(error.value)
