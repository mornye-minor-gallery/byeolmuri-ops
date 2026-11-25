import json
from pathlib import Path

import httpx2
import pytest
from redis.exceptions import ConnectionError, ResponseError

from byeolmuri_ops.agents import QWEN_MODEL, AgentRegistry, AgentUnavailable
from byeolmuri_ops.analysis import consume_pending
from byeolmuri_ops.collector import FixtureSource, collect_once
from byeolmuri_ops.integrations import GitHubAppConfig, IntegrationError, Integrations
from byeolmuri_ops.store import Store
from byeolmuri_ops.stream import publish_pending

FIXTURE = Path(__file__).parents[1] / "fixtures/play-568.json"
STREAM = "byeolmuri:incidents"
PLAY_ID = "apps/com.byeolmuri.app/synthetic-568"


class RedisStream:
    def __init__(self):
        self.group = None
        self.new = []
        self.pending = []
        self.acks = []
        self.ack_unavailable = False

    def xadd(self, stream, fields):
        assert stream == STREAM
        entry_id = f"{len(self.new) + len(self.pending) + len(self.acks) + 1}-0"
        self.new.append((entry_id, fields))
        return entry_id

    def xgroup_create(self, stream, group, id, mkstream):
        assert stream == STREAM and id == "0-0" and mkstream
        if self.group is not None:
            raise ResponseError("BUSYGROUP Consumer Group name already exists")
        self.group = group

    def xreadgroup(self, group, consumer, streams, count):
        assert group == self.group and consumer == "worker"
        if streams == {STREAM: "0"}:
            return [(STREAM, list(self.pending[:count]))]
        assert streams == {STREAM: ">"}
        new, self.new = self.new[:count], self.new[count:]
        self.pending.extend(new)
        return [(STREAM, new)]

    def xack(self, stream, group, entry_id):
        assert stream == STREAM and group == self.group
        if self.ack_unavailable:
            raise ConnectionError("test lost ACK")
        self.pending = [entry for entry in self.pending if entry[0] != entry_id]
        self.acks.append(entry_id)


@pytest.fixture
def queue(tmp_path):
    store = Store(tmp_path / "ops.sqlite3")
    store.initialize()
    redis = RedisStream()
    store.request_run("manual", "sample")
    collect_once(store, FixtureSource(FIXTURE))
    assert publish_pending(store, redis, STREAM) == 1
    return store, redis


def test_old_github_issue_with_matching_symbol_becomes_review_candidate(queue):
    store, redis = queue
    candidates = [
        {
            "number": 568,
            "title": "갤럭시 초기화 크래시",
            "body": "at LiteRtExternalLiteRtBufferContextGetRunOptions",
        },
        {"number": 42, "title": "다른 SIGSEGV", "body": None},
    ]

    def unexpected_model_call(incident):
        pytest.fail("An existing issue candidate should stop draft generation")

    result = consume_pending(
        store, redis, STREAM, lambda: candidates, unexpected_model_call
    )
    analysis = store.list_incidents()[0]["analysis"]
    assert result["review"] == 1
    assert analysis["state"] == "review" and analysis["candidates"] == [568]
    assert store.list_incidents()[0]["github_issue_number"] is None
    assert redis.acks == ["1-0"]


def test_exact_play_id_takes_priority_over_symbol_match(queue):
    store, redis = queue
    candidates = [
        {
            "number": 568,
            "title": "LiteRtExternalLiteRtBufferContextGetRunOptions",
            "body": "",
        },
        {
            "number": 12,
            "title": "별무리 크래시",
            "body": f"<!-- byeolmuri-ops:v1 play_id={PLAY_ID} -->",
        },
        {
            "number": 13,
            "title": "별무리 크래시",
            "body": f"<!-- byeolmuri-ops:v1 play_id={PLAY_ID}-different -->",
        },
    ]
    consume_pending(
        store, redis, STREAM, lambda: candidates, lambda incident: pytest.fail()
    )
    assert store.list_incidents()[0]["analysis"]["candidates"] == [12]


def test_model_failure_stays_pending_and_saved_draft_survives_missing_ack(queue):
    store, redis = queue
    calls = []

    def draft(incident):
        calls.append(incident["issue"]["play_id"])
        if len(calls) == 1:
            raise AgentUnavailable("agent_draft_unreachable")
        assert incident["issue"]["affected_users"] == 6
        return {
            "title": "갤럭시 초기화 크래시",
            "body": "LiteRT 함수에서 SIGSEGV가 관측됐습니다.",
        }

    assert consume_pending(store, redis, STREAM, list, draft)["retry"] == 1
    assert store.list_incidents()[0]["analysis"]["error"] == "agent_draft_unreachable"
    assert redis.acks == [] and len(redis.pending) == 1

    redis.ack_unavailable = True
    with pytest.raises(ConnectionError):
        consume_pending(store, redis, STREAM, list, draft)
    assert store.list_incidents()[0]["analysis"]["state"] == "draft"

    redis.ack_unavailable = False
    redis.xadd(
        STREAM,
        {
            "kind": "incident.updated",
            "payload": json.dumps({"schema_version": 1, "issue": {"play_id": PLAY_ID}}),
        },
    )
    assert consume_pending(store, redis, STREAM, list, draft)["skipped"] == 2
    assert calls == [PLAY_ID, PLAY_ID]
    assert redis.acks == ["1-0", "2-0"]


def test_linked_incident_skips_network(queue):
    store, redis = queue
    store.link_issue(PLAY_ID, 568)

    def fail(*args):
        pytest.fail("Already-linked incident should not need network calls")

    assert consume_pending(store, redis, STREAM, fail, fail)["skipped"] == 1
    assert redis.acks == ["1-0"]


def test_github_failure_leaves_analysis_for_retry(queue):
    store, redis = queue

    def github_unavailable():
        raise IntegrationError(502, "github_unavailable")

    result = consume_pending(
        store, redis, STREAM, github_unavailable, lambda incident: pytest.fail()
    )
    assert result["state"] == "retry" and redis.acks == []
    assert store.get_incident(PLAY_ID)["analysis"]["error"] == "github_unavailable"


def test_github_reads_all_issue_states_with_a_read_scoped_token(
    queue, tmp_path, google_test_key
):
    store, _ = queue
    key = tmp_path / "fixture.pem"
    key.write_bytes(google_test_key.as_pem(private=True))
    repo_path = "/repos/mornye-minor-gallery/PetAI"

    def github(request):
        if request.url.path == repo_path + "/installation":
            return httpx2.Response(200, json={"id": 42})
        if request.url.path == "/app/installations/42/access_tokens":
            assert json.loads(request.content) == {
                "repositories": ["PetAI"],
                "permissions": {"issues": "read"},
            }
            return httpx2.Response(
                201,
                json={"token": "test-installation", "permissions": {"issues": "read"}},
            )
        assert request.url.path == repo_path + "/issues" and request.method == "GET"
        assert request.headers["authorization"] == "Bearer test-installation"
        assert request.url.params["state"] == "all"
        if request.url.params["page"] == "1":
            return httpx2.Response(
                200,
                headers={"link": '<https://unused.example.invalid/next>; rel="next"'},
                json=[{"number": 400, "title": "PR", "body": None, "pull_request": {}}],
            )
        assert request.url.params["page"] == "2"
        return httpx2.Response(
            200, json=[{"number": 568, "title": "크래시", "body": None}]
        )

    integrations = Integrations(
        store,
        github=GitHubAppConfig("fixture", key),
        transport=httpx2.MockTransport(github),
    )
    assert integrations.list_github_issues() == [
        {"number": 568, "title": "크래시", "body": None}
    ]


@pytest.mark.parametrize("valid", [True, False])
def test_qwen_receives_only_observed_facts_and_returns_validated_draft(queue, valid):
    store, _ = queue

    def qwen(request):
        assert str(request.url) == "http://qwen.example.invalid/v1/chat/completions"
        payload = json.loads(request.content)
        assert payload["model"] == QWEN_MODEL
        facts = json.loads(payload["messages"][1]["content"])
        assert facts["affected_users"] == 6
        assert facts["window_end"] == store.get_incident(PLAY_ID)["window_end"]
        assert "issue_url" not in facts and "play_id" not in facts
        draft = {"title": "LiteRT 크래시", "body": "SIGSEGV를 확인했습니다."}
        content = json.dumps(draft) if valid else "incomplete output"
        return httpx2.Response(
            200, json={"choices": [{"message": {"content": content}}]}
        )

    address = "http://qwen.example.invalid/v1"
    registry = AgentRegistry(
        store, qwen_base_url=address, transport=httpx2.MockTransport(qwen)
    )
    registry.save(
        "qwen-oci",
        {"provider": "compatible", "base_url": address, "model_id": QWEN_MODEL},
        "fixture",
    )
    if valid:
        assert (
            registry.draft_incident(store.get_incident(PLAY_ID))["title"]
            == "LiteRT 크래시"
        )
    else:
        with pytest.raises(AgentUnavailable, match="^agent_draft_response_invalid$"):
            registry.draft_incident(store.get_incident(PLAY_ID))


def test_operator_can_read_persisted_analysis(tmp_path, operator_client):
    store = Store(tmp_path / "ops.sqlite3")
    store.request_run("manual", "sample")
    collect_once(store, FixtureSource(FIXTURE))
    store.save_incident_analysis(PLAY_ID, {"state": "review", "candidates": [568]})

    reply = operator_client.get("/ops/api/incidents")
    assert reply.status_code == 200
    assert reply.json()[0]["analysis"] == {"state": "review", "candidates": [568]}
    operator_client.cookies.clear()
    assert operator_client.get("/ops/api/incidents").status_code == 401
