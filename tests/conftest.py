import base64
import hashlib
from time import time
from urllib.parse import parse_qs, urlsplit

import httpx2
import pytest
from fastapi.testclient import TestClient
from joserfc import jwt
from joserfc.jwk import RSAKey

from byeolmuri_ops import auth
from byeolmuri_ops.api import create_app
from byeolmuri_ops.auth import GoogleLoginConfig
from byeolmuri_ops.store import Store

ORIGIN = "http://127.0.0.1:8765"
ISSUER = "https://accounts.google.com"
TOKEN_URL = "https://oauth2.googleapis.com/token"
JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
OPERATOR = "fixture-operator@example.com"


class GoogleFixture:
    def __init__(self, config, key):
        self.config = config
        self.key = key
        self.overrides = {}
        self.token_available = True
        self.include_id_token = True
        self.last_challenge = None
        self.last_nonce = None
        self.exchanges = 0

    def response(self, request):
        if request.url.path == "/.well-known/openid-configuration":
            return httpx2.Response(
                200,
                json={
                    "issuer": ISSUER,
                    "authorization_endpoint": f"{ISSUER}/o/oauth2/v2/auth",
                    "token_endpoint": TOKEN_URL,
                    "jwks_uri": JWKS_URL,
                    "id_token_signing_alg_values_supported": ["RS256"],
                },
            )
        if str(request.url) == JWKS_URL:
            return httpx2.Response(
                200, json={"keys": [self.key.as_dict(private=False)]}
            )
        assert str(request.url) == TOKEN_URL
        self.exchanges += 1
        if not self.token_available:
            raise httpx2.ConnectTimeout("test provider unavailable", request=request)
        params = parse_qs(request.content.decode())
        assert params["redirect_uri"] == [self.config.redirect_uri]
        digest = hashlib.sha256(params["code_verifier"][0].encode()).digest()
        assert (
            base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
            == self.last_challenge
        )
        now = int(time())
        claims = {
            "iss": ISSUER,
            "aud": self.config.client_id,
            "sub": "fixture-google-subject",
            "iat": now,
            "exp": now + 300,
            "nonce": self.last_nonce,
            "email": OPERATOR,
            "email_verified": True,
            "hd": "example.com",
        }
        id_token = jwt.encode(
            {"alg": "RS256", "kid": "fixture"},
            claims | self.overrides,
            self.key,
        )
        token = {
            "token_type": "Bearer",
            "access_token": "fixture-token",
            "expires_in": 300,
        }
        if self.include_id_token:
            token["id_token"] = id_token
        return httpx2.Response(200, json=token)

    def start(self, browser):
        response = browser.get("/ops/auth/login")
        assert response.status_code == 302
        url = urlsplit(response.headers["location"])
        assert url.hostname == "accounts.google.com"
        params = parse_qs(url.query)
        assert set(params["scope"][0].split()) == {"openid", "email"}
        assert params["redirect_uri"] == [self.config.redirect_uri]
        assert params["code_challenge_method"] == ["S256"]
        self.last_challenge = params["code_challenge"][0]
        self.last_nonce = params["nonce"][0]
        return params["state"][0]

    @staticmethod
    def finish(browser, state):
        return browser.get(
            "/ops/auth/callback", params={"code": "fixture-code", "state": state}
        )


@pytest.fixture(scope="session")
def google_test_key():
    return RSAKey.generate_key(2048, {"kid": "fixture"})


@pytest.fixture
def login_config():
    return GoogleLoginConfig(
        client_id="fixture.apps.googleusercontent.com",
        client_secret="test-client-setting",
        session_secret="test-session-setting-only_which-is-long",
        redirect_uri=f"{ORIGIN}/ops/auth/callback",
    )


@pytest.fixture
def fake_google(monkeypatch, login_config, google_test_key):
    google = GoogleFixture(login_config, google_test_key)
    make_client = auth.build_google_client

    def build(config):
        client = make_client(config)
        client.client_kwargs["transport"] = httpx2.MockTransport(google.response)
        return client

    monkeypatch.setattr(auth, "build_google_client", build)
    return google


@pytest.fixture
def browser(tmp_path, fake_google, login_config):
    app = create_app(Store(tmp_path / "ops.sqlite3"), login=login_config)
    with TestClient(
        app, base_url=ORIGIN, follow_redirects=False, headers={"Origin": ORIGIN}
    ) as client:
        yield client


@pytest.fixture
def operator_client(browser, fake_google):
    assert fake_google.finish(browser, fake_google.start(browser)).status_code == 303
    return browser
