import fcntl
import re
from collections import Counter
from datetime import UTC, datetime, timedelta
from html import escape
from textwrap import indent

from .analysis import issue_marker, match_github_issues
from .collector import PLAY_PACKAGE
from .integrations import IntegrationError, Integrations, UnconfirmedDelivery
from .publication_store import IssuePublications, PublicationPolicy
from .store import Store

PLAY_ID = re.compile(rf"apps/{re.escape(PLAY_PACKAGE)}/[A-Za-z0-9_/.:~-]+")
PLAY_CONSOLE_URL = re.compile(r"https://play\.google\.com/console/[^\s<>()]+")
IN_FLIGHT = {"creating", "uncertain"}


def _hold_reason(
    incident: dict, source: str | None, now: float, min_users: int
) -> str | None:
    issue = incident["issue"]
    if source != "play":
        return "publication_non_play"
    if issue["error_type"] != "CRASH":
        return "publication_not_crash"
    if issue["affected_users"] < min_users:
        return "publication_low_impact"
    if (
        not PLAY_ID.fullmatch(issue["play_id"])
        or not PLAY_CONSOLE_URL.fullmatch(issue.get("issue_url") or "")
        or not issue.get("version_code")
        or not issue.get("location")
    ):
        return "publication_insufficient_evidence"
    try:
        start = datetime.fromisoformat(incident["window_start"])
        end = datetime.fromisoformat(incident["window_end"])
        report = datetime.fromisoformat(issue.get("last_report_at") or "")
        latest_complete_hour = datetime.fromtimestamp(now, UTC).replace(
            minute=0, second=0, microsecond=0
        )
        if (
            end == latest_complete_hour
            and start <= report < end
            and end - start <= timedelta(hours=24)
        ):
            return None
    except (TypeError, ValueError):
        return "publication_invalid_window"
    return "publication_stale_window"


def _issue_content(incident: dict) -> tuple[str, str]:
    draft = incident["analysis"]["draft"]
    issue = incident["issue"]
    title = " ".join(draft["title"].split()).replace("@", "＠")
    cause = escape(" ".join((issue.get("cause") or "확인 중").split())).replace(
        "@", "＠"
    )
    location = escape(" ".join(issue["location"].split())).replace("@", "＠")
    summary = indent(draft["body"], "    ", lambda line: True)
    body = (
        f"{issue_marker(issue['play_id'])}\n\n"
        f"## Play 관측\n"
        f"- 발생 {issue['report_count']}건 · 영향 사용자 추정 {issue['affected_users']}명\n"
        f"- 관측된 최신 앱 버전 `versionCode {issue['version_code']}`\n"
        f"- 집계 구간 {incident['window_start']} ~ {incident['window_end']}\n"
        f"- 오류 {cause}\n- 위치 {location}\n"
        f"- [Play Console 원문]({issue['issue_url']})\n\n"
        f"## 분석 초안\n\n{summary}\n"
    )
    return title, body


def preview_policy(store: Store, policy: PublicationPolicy) -> dict[str, int]:
    publications = IssuePublications(store)
    now = store.clock()
    eligible = sum(
        not _hold_reason(
            incident,
            publications.latest_source(incident["issue"]["play_id"]),
            now,
            policy.min_users,
        )
        for incident in store.list_incidents()
        if not incident["github_issue_number"]
        and incident.get("analysis", {}).get("state") == "draft"
        and incident.get("publication", {}).get("state") not in IN_FLIGHT
    )
    return {
        "eligible": eligible,
        "available_slots": publications.available_slots(policy),
    }


def publish_issues(store: Store, destinations: Integrations) -> dict:
    path = store.path.resolve()
    with path.with_suffix(path.suffix + ".publication.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {"state": "busy"}
        publications = IssuePublications(store)
        counts = Counter(
            {
                "linked": 0,
                "published": 0,
                "held": 0,
                "retry": 0,
                "uncertain": 0,
                "alerts_sent": 0,
                "alerts_pending": 0,
                "alerts_uncertain": 0,
            }
        )
        # Use one policy for the batch, including reservations after an operator saves.
        policy = PublicationPolicy(**publications.get_policy()["policy"])
        _publish_pending(store, publications, destinations, counts, policy)
        _send_alerts(publications, destinations, counts)
    return {
        "state": "attention"
        if any(
            counts[k]
            for k in ("retry", "uncertain", "alerts_pending", "alerts_uncertain")
        )
        else "ok",
        **counts,
    }


def _publish_pending(
    store: Store,
    publications: IssuePublications,
    destinations: Integrations,
    counts: Counter,
    policy: PublicationPolicy,
) -> None:
    pending = [
        incident
        for incident in store.list_incidents()
        if (
            incident.get("publication", {}).get("state") in IN_FLIGHT
            or (
                not incident["github_issue_number"]
                and incident.get("analysis", {}).get("state") in {"review", "draft"}
            )
        )
    ]
    if not pending:
        return
    try:
        github_issues = destinations.list_github_issues()
    except IntegrationError as exc:
        for incident in pending:
            play_id = incident["issue"]["play_id"]
            if incident.get("publication", {}).get("state") in IN_FLIGHT:
                publications.fail_creation(play_id, "uncertain", exc.code)
                counts["uncertain"] += 1
            else:
                publications.defer(play_id, "retry", exc.code)
                counts["retry"] += 1
        return
    for incident in sorted(pending, key=lambda item: -item["issue"]["affected_users"]):
        _publish_incident(
            incident, github_issues, store, publications, destinations, counts, policy
        )


def _publish_incident(
    incident: dict,
    github_issues: list[dict],
    store: Store,
    publications: IssuePublications,
    destinations: Integrations,
    counts: Counter,
    policy: PublicationPolicy,
) -> None:
    issue = incident["issue"]
    play_id = issue["play_id"]
    state = incident.get("publication", {}).get("state")
    exact, related = match_github_issues(incident, github_issues)
    if len(exact) == 1 and incident["github_issue_number"] in (None, exact[0]):
        created = publications.confirm(play_id, exact[0])
        counts["published" if created else "linked"] += 1
        return
    if state in IN_FLIGHT:
        publications.fail_creation(play_id, "uncertain", "github_issue_unconfirmed")
        counts["uncertain"] += 1
        return
    if exact or related or incident["analysis"]["state"] == "review":
        publications.defer(play_id, "held", "publication_existing_candidate")
        counts["held"] += 1
        return
    reason = (
        _hold_reason(
            incident,
            publications.latest_source(play_id),
            store.clock(),
            policy.min_users,
        )
        if policy.enabled
        else "publication_disabled"
    )
    if reason:
        publications.defer(play_id, "held", reason)
        counts["held"] += 1
        return
    reserved = publications.reserve(
        play_id, issue["report_count"], issue["affected_users"], policy.daily_limit
    )
    if reserved == "daily_limit":
        publications.defer(play_id, "held", "publication_daily_limit")
        counts["held"] += 1
    if reserved != "reserved":
        return
    title, body = _issue_content(incident)
    try:
        number = destinations.create_github_issue(title, body)
    except UnconfirmedDelivery as exc:
        publications.fail_creation(play_id, "uncertain", exc.code)
        counts["uncertain"] += 1
        return
    except IntegrationError as exc:
        publications.fail_creation(play_id, "retry", exc.code)
        counts["retry"] += 1
        return
    publications.confirm(play_id, number)
    github_issues.append({"number": number, "title": title, "body": body})
    counts["published"] += 1


def _send_alerts(
    publications: IssuePublications, destinations: Integrations, counts: Counter
) -> None:
    for alert in publications.pending_alerts():
        play_id = alert["play_id"]
        publications.start_alert(play_id)
        try:
            message_id = destinations.send_issue_alert(
                alert["github_issue_number"],
                alert["report_count"],
                alert["affected_users"],
            )
        except UnconfirmedDelivery as exc:
            publications.finish_alert(play_id, "uncertain", error=exc.code)
            counts["alerts_uncertain"] += 1
        except IntegrationError as exc:
            publications.finish_alert(play_id, "pending", error=exc.code)
            counts["alerts_pending"] += 1
        else:
            publications.finish_alert(play_id, "sent", message_id=message_id)
            counts["alerts_sent"] += 1
