import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal

from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    Header,
    HTTPException,
    Request,
    Response,
)
from pydantic import BaseModel, ConfigDict, Field
from redis.exceptions import RedisError

from .agents import AgentRegistry
from .auth import GoogleLoginConfig, install_google_login, require_operator
from .dashboard import install_dashboard
from .integrations import Integrations
from .observations import latest_play_observation
from .publication import preview_policy
from .publication_store import IssuePublications, PublicationPolicy
from .store import Store
from .stream import connect_redis


class ConfigPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    collection_enabled: bool | None = None
    lookback_hours: Annotated[int, Field(ge=1, le=168)] | None = None


class IssuePolicyInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    enabled: bool
    min_users: Annotated[int, Field(ge=1, le=2**53 - 1)]
    daily_limit: Annotated[int, Field(ge=1, le=2**53 - 1)]


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["collect"] = "collect"


def create_app(
    store: Store,
    redis_url: str | None = None,
    *,
    login: GoogleLoginConfig | None = None,
    integrations: Integrations | None = None,
    agents: AgentRegistry | None = None,
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        store.initialize()
        app.state.redis = connect_redis(redis_url) if redis_url else None
        try:
            yield
        finally:
            if app.state.redis is not None:
                app.state.redis.close()

    app = FastAPI(title="별무리 장애 운영", lifespan=lifespan)
    install_google_login(app, login)
    ops = APIRouter(dependencies=[Depends(require_operator)], tags=["운영"])
    browser = APIRouter(
        prefix="/ops/api", dependencies=[Depends(require_operator)], tags=["대시보드"]
    )

    @app.get("/health/live")
    def liveness() -> dict[str, str]:
        return {"status": "ok"}

    @browser.get("/health")
    def health_snapshot(request: Request) -> dict:
        status = store.health()
        redis = request.app.state.redis
        if redis is None:
            redis_status = "unconfigured"
        else:
            try:
                redis.ping()
                redis_status = "ready"
            except RedisError:
                redis_status = "unavailable"
        last_success = status["last_play_success_at"]
        stale = last_success is None or store.clock() - last_success >= 3600
        oldest_pending = status["oldest_pending_at"]
        backlog_stale = (
            oldest_pending is not None and store.clock() - oldest_pending >= 900
        )
        degraded = (
            redis_status != "ready"
            or status["publish_error"] is not None
            or backlog_stale
            or (status["collection_enabled"] and stale)
        )
        return status | {
            "status": "degraded" if degraded else "ok",
            "redis": redis_status,
            "play_collection_stale": stale,
        }

    @ops.get("/health")
    def health(request: Request, response: Response) -> dict:
        snapshot = health_snapshot(request)
        if snapshot["status"] == "degraded":
            response.status_code = 503
        return snapshot

    @ops.get("/config")
    @browser.get("/config")
    def get_config() -> dict:
        return store.get_config()

    @browser.get("/issue-policy")
    def get_issue_policy() -> dict:
        return IssuePublications(store).get_policy()

    @browser.post("/issue-policy/preview")
    def preview_issue_policy(payload: IssuePolicyInput) -> dict:
        return preview_policy(store, PublicationPolicy(**payload.model_dump()))

    @browser.put("/issue-policy")
    def save_issue_policy(
        payload: IssuePolicyInput,
        operator: Annotated[dict[str, str], Depends(require_operator)],
    ) -> dict:
        return IssuePublications(store).save_policy(
            PublicationPolicy(**payload.model_dump()), operator["subject"]
        )

    @browser.get("/runs")
    def recent_runs() -> list[dict]:
        return store.list_recent_runs(limit=20)

    @browser.get("/observations")
    def observations() -> dict:
        return latest_play_observation(store)

    @browser.get("/incidents")
    def incidents() -> list[dict]:
        return store.list_incidents()

    @ops.patch("/config")
    def patch_config(patch: ConfigPatch) -> dict:
        changes = patch.model_dump(exclude_unset=True)
        if any(value is None for value in changes.values()):
            raise HTTPException(422, "null_config_value")
        return store.update_config(changes)

    @ops.post("/runs", status_code=202)
    def request_run(
        response: Response,
        key: Annotated[
            str,
            Header(
                alias="Idempotency-Key",
                min_length=1,
                max_length=128,
                pattern=r"^[A-Za-z0-9._:-]+$",
            ),
        ],
        _body: RunRequest | None = None,
    ) -> dict:
        run = store.request_run("manual", key)
        response.headers["Location"] = f"/runs/{run['id']}"
        return run

    @ops.get("/runs/{run_id}")
    def get_run(run_id: str) -> dict:
        run = store.get_run(run_id)
        if run is None:
            raise HTTPException(404, "run_not_found")
        return run

    app.include_router(ops)
    app.include_router(browser)
    install_dashboard(
        app,
        integrations if integrations is not None else Integrations(store),
        agents if agents is not None else AgentRegistry(store),
    )
    return app


def app_from_env() -> FastAPI:
    path = Path(os.environ.get("BYEOLMURI_OPS_DB", ".state/ops.sqlite3"))
    store = Store(path)
    return create_app(
        store,
        os.environ.get("BYEOLMURI_REDIS_URL"),
        login=GoogleLoginConfig.from_env(),
        integrations=Integrations.from_env(store),
        agents=AgentRegistry.from_env(store),
    )
