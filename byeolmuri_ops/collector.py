import json
import re
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Protocol

import google.auth
from google.auth.transport.requests import AuthorizedSession
from pydantic import BaseModel, Field
from requests import HTTPError

from .store import Store

PLAY_SCOPE = "https://www.googleapis.com/auth/playdeveloperreporting"
PLAY_BASE = "https://playdeveloperreporting.googleapis.com/v1beta1"
PLAY_PACKAGE = "com.byeolmuri.app"


class Source(Protocol):
    name: str

    def pages(self, start: datetime, end: datetime) -> Iterator[dict]: ...


class PlayVersion(BaseModel):
    version_code: int | None = Field(default=None, alias="versionCode", ge=1)


class PlayIssue(BaseModel):
    play_id: str = Field(alias="name", min_length=1)
    error_type: str = Field(alias="type", min_length=1)
    cause: str | None = None
    location: str | None = None
    report_count: int = Field(alias="errorReportCount", ge=0)
    affected_users: int = Field(alias="distinctUsers", ge=0)
    last_report_at: str | None = Field(default=None, alias="lastErrorReportTime")
    issue_url: str | None = Field(default=None, alias="issueUri")
    last_app_version: PlayVersion | None = Field(default=None, alias="lastAppVersion")


class PlayPage(BaseModel):
    issues: list[PlayIssue] = Field(default_factory=list, alias="errorIssues")
    next_token: str | None = Field(default=None, alias="nextPageToken")


class PlayHttpError(RuntimeError):
    def __init__(self, status: int):
        super().__init__(f"play_http_{status}")
        self.status = status


class FixtureSource:
    name = "fixture"

    def __init__(self, path: Path):
        self.path = Path(path)

    def pages(self, start: datetime, end: datetime) -> Iterator[dict]:
        yield json.loads(self.path.read_text(encoding="utf-8"))


class PlaySource:
    name = "play"

    def __init__(self, package_name: str):
        if not re.fullmatch(
            r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+", package_name
        ):
            raise ValueError("invalid_android_package_name")
        self.package_name = package_name

    def _search(self, client: AuthorizedSession, params: dict, timeout: float) -> dict:
        path = f"{PLAY_BASE}/apps/{self.package_name}/errorIssues:search"
        response = client.get(path, params=params, timeout=timeout)
        try:
            response.raise_for_status()
        except HTTPError:
            raise PlayHttpError(response.status_code) from None
        return response.json()

    def check_access(self) -> None:
        credentials, _ = google.auth.default(scopes=[PLAY_SCOPE])
        with AuthorizedSession(
            credentials, refresh_timeout=4, max_refresh_attempts=0
        ) as client:
            # Google uses the last 24 hours when the interval is omitted. An
            # empty page confirms access just as well as a page with issues.
            PlayPage.model_validate(self._search(client, {"pageSize": 1}, timeout=5))

    def pages(self, start: datetime, end: datetime) -> Iterator[dict]:
        params = {
            "pageSize": 100,
            **_time_params("startTime", start),
            **_time_params("endTime", end),
        }
        credentials, _ = google.auth.default(scopes=[PLAY_SCOPE])
        seen_tokens: set[str] = set()
        with AuthorizedSession(credentials, refresh_timeout=15) as client:
            while True:
                raw = self._search(client, params, timeout=20)
                yield raw
                token = raw.get("nextPageToken")
                if not token:
                    return
                if token in seen_tokens:
                    raise ValueError("repeated_play_page_token")
                seen_tokens.add(token)
                params["pageToken"] = token


def _time_params(key: str, value: datetime) -> dict[str, int]:
    return {
        f"interval.{key}.year": value.year,
        f"interval.{key}.month": value.month,
        f"interval.{key}.day": value.day,
        f"interval.{key}.hours": value.hour,
    }


def collect_once(store: Store, source: Source) -> dict | None:
    run = store.claim_run(source.name)
    if run is None:
        return None

    try:
        # Play requires hour-aligned UTC bounds. Re-reading a moving window
        # also picks up reports that arrived after an earlier request.
        end = datetime.fromtimestamp(run.started_at, UTC).replace(
            minute=0, second=0, microsecond=0
        )
        start = end - timedelta(hours=run.lookback_hours)
        issues: dict[str, dict] = {}
        for raw in source.pages(start, end):
            page = PlayPage.model_validate(raw)
            for issue in page.issues:
                item = issue.model_dump(exclude={"last_app_version"})
                item["version_code"] = (
                    issue.last_app_version.version_code
                    if issue.last_app_version
                    else None
                )
                issues[issue.play_id] = item
            store.heartbeat(run)
        return store.save_collection(
            run, list(issues.values()), start.isoformat(), end.isoformat()
        )
    except Exception as exc:
        reason = str(exc) if isinstance(exc, PlayHttpError) else type(exc).__name__
        store.fail_run(run, reason)
        raise
