import fcntl
import json
import re
from collections import Counter
from collections.abc import Callable

from redis import Redis
from redis.exceptions import ResponseError

from .agents import AgentUnavailable
from .integrations import IntegrationError
from .store import Store

GROUP = "incident-analysis"
# The host lock guarantees one reader with this identity and lets restarts
# recover unfinished deliveries under the same consumer name.
CONSUMER = "worker"
SYMBOL = re.compile(r"[a-z_][a-z0-9_.$:]{7,}", re.IGNORECASE | re.ASCII)
GENERIC_PREFIXES = ("android.", "androidx.", "java.", "javax.", "kotlin.")


def issue_marker(play_id: str) -> str:
    return f"<!-- byeolmuri-ops:v1 play_id={play_id} -->"


def match_github_issues(
    incident: dict, issues: list[dict]
) -> tuple[list[int], list[int]]:
    issue = incident["issue"]
    marker = issue_marker(issue["play_id"])
    symbol_text = " ".join(issue.get(field) or "" for field in ("cause", "location"))
    tokens = {value.casefold().rstrip(".:") for value in SYMBOL.findall(symbol_text)}
    symbols = {
        token
        for token in tokens
        if not token.startswith(GENERIC_PREFIXES)
        and not token.endswith((".so", "exception", "error"))
    }
    exact = []
    related = []
    for candidate in issues:
        if marker in (candidate["body"] or "").splitlines():
            exact.append(candidate["number"])
            continue
        text = candidate["title"] + " " + (candidate["body"] or "")
        if symbols.intersection(
            token.casefold().rstrip(".:") for token in SYMBOL.findall(text)
        ):
            related.append(candidate["number"])
    return list(dict.fromkeys(exact)), list(dict.fromkeys(related))


def _candidate_issues(incident: dict, issues: list[dict]) -> list[int]:
    exact, related = match_github_issues(incident, issues)
    return (exact or related)[:5]


def _event_play_id(fields: dict) -> str | None:
    if fields.get("kind") not in {"incident.observed", "incident.updated"}:
        return None
    try:
        payload = json.loads(fields["payload"])
        play_id = payload["issue"]["play_id"]
    except (KeyError, TypeError, ValueError):
        return None
    if payload.get("schema_version") == 1 and isinstance(play_id, str) and play_id:
        return play_id
    return None


def consume_pending(
    store: Store,
    redis: Redis,
    stream: str,
    list_issues: Callable[[], list[dict]],
    make_draft: Callable[[dict], dict[str, str]],
) -> dict:
    lock_path = store.path.resolve().with_suffix(store.path.suffix + ".analysis.lock")
    with lock_path.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {"state": "busy"}
        try:
            redis.xgroup_create(stream, GROUP, id="0-0", mkstream=True)
        except ResponseError as exc:
            if not str(exc).startswith("BUSYGROUP "):
                raise
        return _consume_batch(store, redis, stream, list_issues, make_draft)


def _consume_batch(
    store: Store,
    redis: Redis,
    stream: str,
    list_issues: Callable[[], list[dict]],
    make_draft: Callable[[dict], dict[str, str]],
) -> dict:
    counts = Counter({"review": 0, "draft": 0, "retry": 0, "invalid": 0, "skipped": 0})
    issues = []
    github_checked = False
    github_error = None
    retrying = set()
    for cursor in ("0", ">"):
        batches = redis.xreadgroup(GROUP, CONSUMER, {stream: cursor}, count=5)
        for _, entries in batches:
            for entry_id, fields in entries:
                play_id = _event_play_id(fields)
                incident = store.get_incident(play_id) if play_id else None
                if incident is None:
                    counts["invalid"] += 1
                    continue
                previous = incident.get("analysis")
                if incident["github_issue_number"] or (
                    previous and previous["state"] != "retry"
                ):
                    counts["skipped"] += 1
                    redis.xack(stream, GROUP, entry_id)
                    continue
                if play_id in retrying:
                    counts["retry"] += 1
                    continue
                if not github_checked:
                    github_checked = True
                    try:
                        issues = list_issues()
                    except IntegrationError as exc:
                        github_error = exc.code
                try:
                    if github_error:
                        result = {"state": "retry", "error": github_error}
                    elif candidates := _candidate_issues(incident, issues):
                        result = {"state": "review", "candidates": candidates}
                    else:
                        result = {"state": "draft", "draft": make_draft(incident)}
                except AgentUnavailable as exc:
                    result = {"state": "retry", "error": str(exc)}
                store.save_incident_analysis(play_id, result)
                counts[result["state"]] += 1
                if result["state"] == "retry":
                    retrying.add(play_id)
                else:
                    redis.xack(stream, GROUP, entry_id)
    return {
        "state": "retry" if counts["retry"] or counts["invalid"] else "ok",
        **counts,
    }
