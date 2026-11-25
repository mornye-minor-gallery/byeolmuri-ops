import json
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from google.auth.exceptions import DefaultCredentialsError, GoogleAuthError
from requests import RequestException
from starlette.staticfiles import StaticFiles

from .agents import AgentRegistry, AgentUnavailable
from .auth import require_operator
from .collector import PLAY_PACKAGE, PlayHttpError, PlaySource
from .integrations import IntegrationError, Integrations

SITE_DIRECTORY = Path(__file__).resolve().parent.parent / "site/ops"
Operator = Annotated[dict[str, str], Depends(require_operator)]


async def read_credential_json(
    request: Request, limit: int, invalid: str, too_large: str
) -> dict:
    # Never echo submitted credentials, including when parsing fails.
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > limit:
            raise HTTPException(413, too_large)
        body.extend(chunk)
    try:
        payload = json.loads(body)
    except ValueError:
        raise HTTPException(422, invalid) from None
    if not isinstance(payload, dict):
        raise HTTPException(422, invalid)
    return payload


def install_dashboard(
    app: FastAPI, integrations: Integrations, agents: AgentRegistry
) -> None:
    router = APIRouter(
        prefix="/ops/api/integrations",
        tags=["연결"],
        dependencies=[Depends(require_operator)],
    )

    @router.get("")
    def status() -> dict:
        return integrations.status()

    @router.get("/play")
    def play_status() -> dict:
        return {
            "package_name": PLAY_PACKAGE,
            "last_play_success_at": integrations.store.health()["last_play_success_at"],
        }

    @router.post("/play/check")
    def check_play() -> dict:
        try:
            PlaySource(PLAY_PACKAGE).check_access()
        except DefaultCredentialsError:
            raise HTTPException(503, "play_credentials_unavailable") from None
        except PlayHttpError as exc:
            status = 422 if exc.status in {401, 403, 404} else 502
            raise HTTPException(status, str(exc)) from None
        except GoogleAuthError:
            raise HTTPException(502, "play_authentication_failed") from None
        except (ValueError, RequestException):
            raise HTTPException(502, "play_check_unavailable") from None
        return {"state": "ready", "package_name": PLAY_PACKAGE}

    @router.put("/discord")
    async def register_discord(request: Request, operator: Operator) -> dict:
        payload = await read_credential_json(
            request,
            2048,
            "discord_webhook_url_invalid",
            "discord_webhook_input_too_large",
        )
        url = payload.get("webhook_url")
        if not isinstance(url, str):
            raise HTTPException(422, "discord_webhook_url_invalid")
        try:
            return await run_in_threadpool(
                integrations.register_discord, url, operator["subject"]
            )
        except IntegrationError as exc:
            raise HTTPException(exc.status, exc.code) from None

    @router.post("/discord/test")
    def send_discord_test() -> dict:
        try:
            integrations.send_discord_test()
        except IntegrationError as exc:
            raise HTTPException(exc.status, exc.code) from None
        return {"state": "sent"}

    @router.post("/github/check")
    def check_github() -> dict:
        try:
            return integrations.check_github()
        except IntegrationError as exc:
            raise HTTPException(exc.status, exc.code) from None

    app.include_router(router)
    agent_routes = APIRouter(
        prefix="/ops/api/agents",
        tags=["에이전트"],
        dependencies=[Depends(require_operator)],
    )

    @agent_routes.get("")
    def list_agents() -> dict:
        return agents.list()

    @agent_routes.put("/{agent_id}")
    async def save_agent(agent_id: str, request: Request, operator: Operator) -> dict:
        payload = await read_credential_json(
            request, 4096, "agent_configuration_invalid", "agent_input_too_large"
        )
        try:
            return await run_in_threadpool(
                agents.save, agent_id, payload, operator["subject"]
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        except AgentUnavailable as exc:
            raise HTTPException(503, str(exc)) from None

    @agent_routes.post("/{agent_id}/check")
    def check_agent(agent_id: str) -> dict:
        try:
            return agents.check(agent_id)
        except KeyError:
            raise HTTPException(404, "agent_not_found") from None
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        except AgentUnavailable as exc:
            raise HTTPException(502, str(exc)) from None

    app.include_router(agent_routes)
    app.mount(
        "/ops", StaticFiles(directory=SITE_DIRECTORY, html=True), name="dashboard"
    )
