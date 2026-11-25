import logging
import os
import re
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from time import time

import httpx2
from cryptography.fernet import Fernet, InvalidToken
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import RSAKey

from .store import Store

GITHUB_REPOSITORY = "mornye-minor-gallery/PetAI"
DISCORD_URL = re.compile(
    r"https://discord\.com/api/(?:v10/)?webhooks/([0-9]{17,20})/([a-zA-Z0-9_-]{1,200})"
)
GITHUB_HEADERS = {
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2026-03-10",
}


def without_discord_credentials(record: logging.LogRecord) -> bool:
    # HTTPX logs full request URLs at INFO, including Discord's path credential.
    message = record.getMessage()
    return "/webhooks/" not in message or "discord.com/" not in message


logging.getLogger("httpx2").addFilter(without_discord_credentials)


class IntegrationError(Exception):
    def __init__(self, status: int, code: str):
        super().__init__(code)
        self.status = status
        self.code = code


class UnconfirmedDelivery(IntegrationError):
    """The destination may have accepted the request before the response was lost."""


@dataclass(frozen=True)
class GitHubAppConfig:
    client_id: str
    private_key_file: Path

    @classmethod
    def from_env(cls) -> "GitHubAppConfig | None":
        client_id = os.environ.get("BYEOLMURI_GITHUB_APP_CLIENT_ID", "").strip()
        path = os.environ.get("BYEOLMURI_GITHUB_APP_PRIVATE_KEY_FILE", "").strip()
        if not (client_id or path):
            return None
        if not (client_id and path):
            raise ValueError(
                "GitHub App requires BYEOLMURI_GITHUB_APP_CLIENT_ID and BYEOLMURI_GITHUB_APP_PRIVATE_KEY_FILE"
            )
        return cls(client_id, Path(path))

    def signed_jwt(self) -> str:
        try:
            key = RSAKey.import_key(self.private_key_file.read_bytes())
            now = int(time())
            return jwt.encode(
                {"alg": "RS256"},
                {"iss": self.client_id, "iat": now - 60, "exp": now + 300},
                key,
            )
        except (OSError, ValueError, JoseError):
            raise IntegrationError(503, "github_app_key_unavailable") from None


def upstream_object(response: httpx2.Response, status: int, error_prefix: str) -> dict:
    if response.status_code != status:
        failure_status = (
            422 if response.status_code in {400, 401, 403, 404, 422} else 502
        )
        raise IntegrationError(
            failure_status, f"{error_prefix}_http_{response.status_code}"
        )
    try:
        body = response.json()
    except ValueError:
        raise IntegrationError(502, f"{error_prefix}_invalid_response") from None
    if not isinstance(body, dict):
        raise IntegrationError(502, f"{error_prefix}_invalid_response")
    return body


def _write_and_confirm(
    client: httpx2.Client, url: str, status: int, operation: str, **kwargs
) -> dict:
    try:
        reply = client.post(url, **kwargs)
    except (httpx2.ConnectError, httpx2.ConnectTimeout):
        raise IntegrationError(502, f"{operation}_unreachable") from None
    except httpx2.HTTPError:
        raise UnconfirmedDelivery(502, f"{operation}_unconfirmed") from None
    if reply.status_code in {400, 401, 403, 404, 410, 422, 429}:
        raise IntegrationError(502, f"{operation}_http_{reply.status_code}")
    try:
        return upstream_object(reply, status, operation)
    except IntegrationError:
        raise UnconfirmedDelivery(502, f"{operation}_unconfirmed") from None


class Integrations:
    def __init__(
        self,
        store: Store,
        *,
        discord_cipher: Fernet | None = None,
        github: GitHubAppConfig | None = None,
        transport: httpx2.BaseTransport | None = None,
    ):
        self.store = store
        self.discord_cipher = discord_cipher
        self.github = github
        self.transport = transport

    @classmethod
    def from_env(cls, store: Store) -> "Integrations":
        key = os.environ.get("BYEOLMURI_DISCORD_WEBHOOK_KEY", "").strip()
        try:
            cipher = Fernet(key) if key else None
        except ValueError:
            raise ValueError("invalid BYEOLMURI_DISCORD_WEBHOOK_KEY") from None
        return cls(store, discord_cipher=cipher, github=GitHubAppConfig.from_env())

    def _client(self, **kwargs) -> httpx2.Client:
        return httpx2.Client(
            timeout=5.0,
            follow_redirects=False,
            trust_env=False,
            transport=self.transport,
            **kwargs,
        )

    def status(self) -> dict:
        row = self.store.get_discord_webhook()
        discord: dict = {"state": "unconfigured"}
        if self.discord_cipher is not None:
            discord = {"state": "empty"}
            if row is not None:
                try:
                    self._decrypt_discord(row["webhook_url_encrypted"])
                except IntegrationError as exc:
                    discord = {"state": "unavailable", "error": exc.code}
                else:
                    discord = {
                        "state": "registered",
                        "name": row["name"],
                        "updated_at": row["updated_at"],
                    }
        return {
            "github": {
                "state": "configured" if self.github else "unconfigured",
                "repository": GITHUB_REPOSITORY,
            },
            "discord": discord,
        }

    def register_discord(self, url: str, operator: str) -> dict:
        if self.discord_cipher is None:
            raise IntegrationError(503, "discord_storage_unconfigured")
        match = DISCORD_URL.fullmatch(url.strip())
        if match is None:
            raise IntegrationError(422, "discord_webhook_url_invalid")
        webhook_id, token = match.groups()
        canonical_url = f"https://discord.com/api/webhooks/{webhook_id}/{token}"
        try:
            with self._client() as client:
                details = upstream_object(
                    client.get(canonical_url), 200, "discord_webhook"
                )
        except httpx2.HTTPError:
            raise IntegrationError(502, "discord_unavailable") from None
        name = details.get("name")
        if (
            details.get("id") != webhook_id
            or details.get("type") != 1
            or not isinstance(name, str)
            or not name
        ):
            raise IntegrationError(422, "discord_webhook_not_incoming")
        self.store.set_discord_webhook(
            self.discord_cipher.encrypt(canonical_url.encode()), name, operator
        )
        return {"state": "registered", "name": name}

    def _decrypt_discord(self, ciphertext: bytes) -> str:
        if self.discord_cipher is None:
            raise IntegrationError(503, "discord_storage_unconfigured")
        try:
            url = self.discord_cipher.decrypt(ciphertext).decode()
        except (InvalidToken, UnicodeError):
            raise IntegrationError(503, "discord_storage_key_mismatch") from None
        if not DISCORD_URL.fullmatch(url):
            raise IntegrationError(503, "discord_stored_webhook_invalid")
        return url

    def send_discord_test(self) -> None:
        row = self.store.get_discord_webhook()
        if row is None:
            raise IntegrationError(409, "discord_webhook_not_registered")
        url = self._decrypt_discord(row["webhook_url_encrypted"])
        try:
            with self._client() as client:
                reply = client.post(
                    url,
                    params={"wait": "true"},
                    json={
                        "content": "별무리 옵스에서 보낸 웹훅 테스트입니다.",
                        "allowed_mentions": {"parse": []},
                    },
                )
                message = upstream_object(reply, 200, "discord_test")
        except httpx2.HTTPError:
            raise IntegrationError(502, "discord_test_unconfirmed") from None
        if not isinstance(message.get("id"), str) or not message["id"]:
            raise IntegrationError(502, "discord_test_unconfirmed")

    def send_issue_alert(self, issue_number: int, reports: int, users: int) -> str:
        row = self.store.get_discord_webhook()
        if row is None:
            raise IntegrationError(409, "discord_webhook_not_registered")
        url = self._decrypt_discord(row["webhook_url_encrypted"])
        link = f"https://github.com/{GITHUB_REPOSITORY}/issues/{issue_number}"
        with self._client() as client:
            message = _write_and_confirm(
                client,
                url,
                200,
                "discord_issue",
                params={"wait": "true"},
                json={
                    "content": f"별무리 크래시 이슈 #{issue_number}\n발생 {reports}건 · 영향 사용자 추정 {users}명\n{link}",
                    "allowed_mentions": {"parse": []},
                },
            )
        message_id = message.get("id")
        if not isinstance(message_id, str) or not message_id.isdigit():
            raise UnconfirmedDelivery(502, "discord_issue_unconfirmed")
        return message_id

    @contextmanager
    def _github_repository(self, issues_permission: str):
        if self.github is None:
            raise IntegrationError(503, "github_app_unconfigured")
        try:
            with self._client(
                base_url="https://api.github.com", headers=GITHUB_HEADERS
            ) as client:
                client.headers["Authorization"] = f"Bearer {self.github.signed_jwt()}"
                repo_path = f"/repos/{GITHUB_REPOSITORY}"
                installation = upstream_object(
                    client.get(f"{repo_path}/installation"), 200, "github_installation"
                )
                installation_id = installation.get("id")
                if type(installation_id) is not int or installation_id <= 0:
                    raise IntegrationError(502, "github_invalid_installation")
                reply = client.post(
                    f"/app/installations/{installation_id}/access_tokens",
                    json={
                        "repositories": [GITHUB_REPOSITORY.split("/")[1]],
                        "permissions": {"issues": issues_permission},
                    },
                )
                token_reply = upstream_object(reply, 201, "github_installation_token")
                permissions = token_reply.get("permissions")
                token = token_reply.get("token")
                if (
                    not isinstance(permissions, dict)
                    or permissions.get("issues") != issues_permission
                ):
                    raise IntegrationError(
                        422, f"github_issues_{issues_permission}_required"
                    )
                if not isinstance(token, str) or not token:
                    raise IntegrationError(502, "github_invalid_installation_token")
                client.headers["Authorization"] = f"Bearer {token}"
                yield client, repo_path
        except httpx2.HTTPError:
            raise IntegrationError(502, "github_unavailable") from None

    def check_github(self) -> dict:
        with self._github_repository("write") as (client, repo_path):
            repo = upstream_object(client.get(repo_path), 200, "github_repository")
        if (
            repo.get("full_name") != GITHUB_REPOSITORY
            or repo.get("has_issues") is not True
        ):
            raise IntegrationError(422, "github_issues_unavailable")
        return {"state": "ready", "repository": GITHUB_REPOSITORY}

    def list_github_issues(self) -> list[dict]:
        issues = []
        page = 1
        with self._github_repository("read") as (client, repo_path):
            while True:
                reply = client.get(
                    f"{repo_path}/issues",
                    params={"state": "all", "per_page": 100, "page": page},
                )
                if reply.status_code != 200:
                    raise IntegrationError(
                        502, f"github_issues_http_{reply.status_code}"
                    )
                try:
                    batch = reply.json()
                except ValueError:
                    raise IntegrationError(
                        502, "github_issues_invalid_response"
                    ) from None
                if not isinstance(batch, list) or any(
                    not isinstance(issue, dict)
                    or type(issue.get("number")) is not int
                    or not isinstance(issue.get("title"), str)
                    or (
                        issue.get("body") is not None
                        and not isinstance(issue["body"], str)
                    )
                    for issue in batch
                ):
                    raise IntegrationError(502, "github_issues_invalid_response")
                issues.extend(
                    {
                        "number": issue["number"],
                        "title": issue["title"],
                        "body": issue.get("body"),
                    }
                    for issue in batch
                    if "pull_request" not in issue
                )
                if "next" not in reply.links:
                    return issues
                page += 1

    def create_github_issue(self, title: str, body: str) -> int:
        with self._github_repository("write") as (client, repo_path):
            issue = _write_and_confirm(
                client,
                f"{repo_path}/issues",
                201,
                "github_issue",
                json={"title": title, "body": body},
            )
        number = issue.get("number")
        if type(number) is not int or number <= 0:
            raise UnconfirmedDelivery(502, "github_issue_unconfirmed")
        return number
