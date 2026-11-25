import os
from dataclasses import dataclass, field
from time import time
from typing import Annotated
from urllib.parse import urlsplit

from authlib.integrations.base_client.errors import OAuthError
from authlib.integrations.starlette_client import OAuth, StarletteOAuth2App
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from httpx2 import HTTPError
from joserfc.errors import JoseError
from starlette.middleware.sessions import SessionMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import RedirectResponse

SESSION_SECONDS = 8 * 60 * 60
AUTH_PREFIX = "/ops/auth"
CALLBACK_PATH = f"{AUTH_PREFIX}/callback"
BROWSER_AUTH_HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}


@dataclass(frozen=True)
class GoogleLoginConfig:
    client_id: str
    client_secret: str = field(repr=False)
    session_secret: str = field(repr=False)
    redirect_uri: str

    def __post_init__(self) -> None:
        if not self.client_id.strip() or not self.client_secret.strip():
            raise ValueError("google_client_credentials_required")
        if len(self.session_secret.strip()) < 32:
            raise ValueError("session_secret_requires_at_least_32_characters")

        try:
            url = urlsplit(self.redirect_uri)
            port = url.port
        except ValueError:
            raise ValueError("invalid_google_redirect_uri") from None
        https_or_loopback = url.scheme == "https" or (
            url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1"}
        )
        if (
            not https_or_loopback
            or not url.hostname
            or not url.hostname.isascii()
            or ":" in url.hostname
            or port == 0
            or url.username is not None
            or url.path != CALLBACK_PATH
            or any(char.isspace() or char in "?#\\" for char in self.redirect_uri)
        ):
            raise ValueError("invalid_google_redirect_uri")

    @property
    def origin(self) -> str:
        url = urlsplit(self.redirect_uri)
        default_port = 443 if url.scheme == "https" else 80
        port = (
            f":{url.port}" if url.port is not None and url.port != default_port else ""
        )
        return f"{url.scheme}://{url.hostname}{port}"

    @classmethod
    def from_env(cls) -> "GoogleLoginConfig | None":
        names = {
            "client_id": "BYEOLMURI_GOOGLE_CLIENT_ID",
            "client_secret": "BYEOLMURI_GOOGLE_CLIENT_SECRET",
            "redirect_uri": "BYEOLMURI_GOOGLE_REDIRECT_URI",
            "session_secret": "BYEOLMURI_SESSION_SECRET",
        }
        values = {
            setting: os.environ.get(name, "").strip() for setting, name in names.items()
        }
        if not any(values.values()):
            return None
        missing = [name for setting, name in names.items() if not values[setting]]
        if missing:
            raise ValueError(f"missing Google login settings: {', '.join(missing)}")
        return cls(
            client_id=values["client_id"],
            client_secret=values["client_secret"],
            session_secret=values["session_secret"],
            redirect_uri=values["redirect_uri"],
        )


def build_google_client(config: GoogleLoginConfig) -> StarletteOAuth2App:
    oauth = OAuth()
    return oauth.register(
        "google",
        client_id=config.client_id,
        client_secret=config.client_secret,
        server_metadata_url="https://accounts.google.com/.well-known/openid-configuration",
        client_kwargs={
            "scope": "openid email",
            "code_challenge_method": "S256",
            "timeout": 10.0,
        },
    )


def require_operator(request: Request, response: Response) -> dict[str, str]:
    config: GoogleLoginConfig | None = request.app.state.google_login
    if config is None:
        raise HTTPException(
            503, "google_login_unconfigured", headers=BROWSER_AUTH_HEADERS
        )
    operator = request.session.get("operator")
    if operator is None or operator["expires_at"] <= time():
        raise HTTPException(
            401, "operator_login_required", headers=BROWSER_AUTH_HEADERS
        )
    # Browsers send Origin on same-origin writes. Require it for cookie-authenticated mutations.
    if (
        request.method not in {"GET", "HEAD", "OPTIONS"}
        and request.headers.get("origin") != config.origin
    ):
        raise HTTPException(
            403, "operator_origin_required", headers=BROWSER_AUTH_HEADERS
        )
    response.headers["Cache-Control"] = "no-store"
    return {"subject": operator["subject"], "email": operator["email"]}


def install_google_login(app: FastAPI, config: GoogleLoginConfig | None) -> None:
    app.state.google_login = config
    google = build_google_client(config) if config else None
    if config is not None:
        app.add_middleware(
            SessionMiddleware,
            secret_key=config.session_secret,
            session_cookie="byeolmuri_operator",
            max_age=SESSION_SECONDS,
            same_site="lax",
            https_only=config.origin.startswith("https://"),
        )
        app.add_middleware(
            TrustedHostMiddleware, allowed_hosts=[urlsplit(config.origin).hostname]
        )

    router = APIRouter(prefix=AUTH_PREFIX, tags=["Google 로그인"])

    @router.get("/login", response_class=RedirectResponse, status_code=302)
    async def login(request: Request) -> RedirectResponse:
        if config is None or google is None:
            raise HTTPException(
                503, "google_login_unconfigured", headers=BROWSER_AUTH_HEADERS
            )
        try:
            response = await google.authorize_redirect(
                request, config.redirect_uri, prompt="select_account"
            )
        except (HTTPError, OAuthError, ValueError):
            raise HTTPException(
                503, "google_login_unavailable", headers=BROWSER_AUTH_HEADERS
            ) from None
        response.headers.update(BROWSER_AUTH_HEADERS)
        return response

    @router.get(
        "/callback",
        response_class=RedirectResponse,
        status_code=303,
        include_in_schema=False,
    )
    async def callback(request: Request) -> RedirectResponse:
        if config is None or google is None:
            raise HTTPException(
                503, "google_login_unconfigured", headers=BROWSER_AUTH_HEADERS
            )
        try:
            token = await google.authorize_access_token(request, leeway=30)
        except HTTPError:
            raise HTTPException(
                503, "google_login_unavailable", headers=BROWSER_AUTH_HEADERS
            ) from None
        except (OAuthError, JoseError, ValueError):
            raise HTTPException(
                400, "google_login_rejected", headers=BROWSER_AUTH_HEADERS
            ) from None

        # With a stored nonce, Authlib supplies userinfo from the verified Google ID token.
        if not token.get("id_token"):
            raise HTTPException(
                400, "google_login_rejected", headers=BROWSER_AUTH_HEADERS
            )
        identity = token.get("userinfo", {})
        subject = identity.get("sub")
        email = identity.get("email", "")
        email = email.casefold() if isinstance(email, str) else ""
        if (
            not isinstance(subject, str)
            or not subject
            or identity.get("email_verified") is not True
            or not email
        ):
            raise HTTPException(
                403, "google_identity_unverified", headers=BROWSER_AUTH_HEADERS
            )

        # The team gateway authorizes access to Ops. Google identifies the operator
        # for the session and for settings changes recorded by Google subject.
        request.session.clear()
        request.session["operator"] = {
            "subject": subject,
            "email": email,
            "expires_at": int(time()) + SESSION_SECONDS,
        }
        return RedirectResponse("/ops/", status_code=303, headers=BROWSER_AUTH_HEADERS)

    @router.get("/session")
    def session(
        operator: Annotated[dict[str, str], Depends(require_operator)],
    ) -> dict[str, str]:
        return operator

    @router.post("/logout", status_code=204, dependencies=[Depends(require_operator)])
    def logout(request: Request) -> Response:
        request.session.clear()
        return Response(status_code=204, headers=BROWSER_AUTH_HEADERS)

    app.include_router(router)
