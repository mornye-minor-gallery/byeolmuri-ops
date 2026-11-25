import argparse
import json
import os
import sqlite3
import sys
from pathlib import Path

from google.auth.exceptions import GoogleAuthError
from redis.exceptions import RedisError

from .agents import AgentRegistry, AgentUnavailable
from .analysis import consume_pending
from .collector import FixtureSource, PlayHttpError, PlaySource, collect_once
from .integrations import Integrations
from .publication import publish_issues
from .store import Store
from .stream import connect_redis, publish_pending

SCHEDULE_SECONDS = 15 * 60


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="byeolmuri-ops")
    root.add_argument(
        "--db",
        type=Path,
        default=os.environ.get("BYEOLMURI_OPS_DB", ".state/ops.sqlite3"),
    )
    commands = root.add_subparsers(dest="command", required=True)

    collect = commands.add_parser("collect", help="대기 중인 수집 요청을 한 번 실행")
    source = collect.add_mutually_exclusive_group(required=True)
    source.add_argument("--fixture", type=Path, help="로컬 Play 응답 샘플")
    source.add_argument(
        "--play", metavar="PACKAGE", help="Play API에서 조회할 Android 앱 패키지"
    )
    collect.add_argument(
        "--schedule", action="store_true", help="현재 15분 구간의 예약 요청 등록"
    )

    publish = commands.add_parser(
        "publish", help="SQLite의 대기 이벤트를 Redis Streams에 발행"
    )
    publish.add_argument("--stream", default="byeolmuri:incidents")

    analyze = commands.add_parser(
        "analyze", help="Redis의 장애를 읽고 기존 이슈 후보나 초안 저장"
    )
    analyze.add_argument("--stream", default="byeolmuri:incidents")
    commands.add_parser(
        "publish-issues",
        help="게시 조건을 충족한 장애의 GitHub 이슈와 Discord 알림 처리",
    )

    commands.add_parser("status", help="수집과 발행 상태 조회")
    commands.add_parser("incidents", help="수집된 장애와 GitHub 이슈 연결 조회")
    link = commands.add_parser(
        "link-issue", help="수집된 장애에 기존 GitHub 이슈 번호 연결"
    )
    link.add_argument("play_id")
    link.add_argument("github_issue_number", type=int)

    agents = commands.add_parser("agents", help="분석 에이전트 연결 설정")
    agent_commands = agents.add_subparsers(dest="agent_action", required=True)
    agent_commands.add_parser("list", help="에이전트 설정 조회")
    register = agent_commands.add_parser("register", help="에이전트 설정 저장")
    register.add_argument("id")
    register.add_argument(
        "--provider", choices=("openai", "gemini", "compatible"), required=True
    )
    register.add_argument("--model-id", required=True)
    register.add_argument("--base-url")
    register.add_argument(
        "--api-key-env", metavar="VARIABLE", help="API 키를 읽을 환경 변수"
    )
    check = agent_commands.add_parser("check", help="모델 목록만 조회")
    check.add_argument("id")
    return root


def execute(args: argparse.Namespace) -> dict:
    store = Store(args.db)
    store.initialize()
    if args.command == "collect":
        source = FixtureSource(args.fixture) if args.fixture else PlaySource(args.play)
        if args.schedule:
            store.schedule_run(str(int(store.clock()) // SCHEDULE_SECONDS))
        run = collect_once(store, source)
        return {"state": "idle"} if run is None else run
    if args.command in {"publish", "analyze"}:
        url = os.environ.get("BYEOLMURI_REDIS_URL")
        if not url:
            raise ValueError("redis_url_required")
        with connect_redis(url) as redis:
            if args.command == "publish":
                return {"published": publish_pending(store, redis, args.stream)}
            return consume_pending(
                store,
                redis,
                args.stream,
                Integrations.from_env(store).list_github_issues,
                AgentRegistry.from_env(store).draft_incident,
            )
    if args.command == "incidents":
        return {"incidents": store.list_incidents()}
    if args.command == "publish-issues":
        return publish_issues(store, Integrations.from_env(store))
    if args.command == "link-issue":
        store.link_issue(args.play_id, args.github_issue_number)
        return {"state": "linked", "github_issue_number": args.github_issue_number}
    if args.command == "agents":
        agents = AgentRegistry.from_env(store)
        if args.agent_action == "list":
            return agents.list()
        if args.agent_action == "check":
            try:
                return agents.check(args.id)
            except KeyError:
                raise AgentUnavailable("agent_not_found") from None
        payload = {
            "provider": args.provider,
            "model_id": args.model_id,
            "base_url": args.base_url,
        }
        if args.api_key_env:
            key = os.environ.get(args.api_key_env, "")
            if not key.strip():
                raise AgentUnavailable("agent_api_key_environment_missing")
            payload["api_key"] = key
        return agents.save(args.id, payload, "local-cli")
    return store.health()


def main() -> int:
    args = parser().parse_args()
    try:
        result = execute(args)
    except (
        GoogleAuthError,
        OSError,
        RedisError,
        RuntimeError,
        ValueError,
        sqlite3.Error,
    ) as exc:
        # Upstream exceptions can contain credentials or report bodies. The
        # database and CLI expose the failure class and safe Play HTTP status.
        error = (
            str(exc)
            if isinstance(exc, (PlayHttpError, AgentUnavailable))
            else type(exc).__name__
        )
        if args.command == "agents" and isinstance(exc, ValueError):
            # The registry exposes validation codes rather than echoing submitted values.
            error = str(exc)
        print(json.dumps({"state": "failed", "error": error}), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    if args.command == "analyze" and result["state"] == "retry":
        return 1
    if args.command == "publish-issues" and result["state"] == "attention":
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
