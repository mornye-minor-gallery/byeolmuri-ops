import httpx2
import pytest
from conftest import ORIGIN
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from byeolmuri_ops.agents import AgentRegistry
from byeolmuri_ops.api import create_app
from byeolmuri_ops.store import Store

API = "/ops/api/agents"
QWEN_BASE = "http://qwen-oci.example:18797/v1"
QWEN_MODEL = "qwen3.8-flash-next-iq3_xxs"
KEY = "fixture-provider-key"


@pytest.fixture
def agent_console(tmp_path, login_config, fake_google):
    store = Store(tmp_path / "ops.sqlite3")
    requests = []
    listing = {"model": QWEN_MODEL}

    def models(request):
        requests.append(request)
        assert request.method == "GET"
        assert request.url.path.endswith("/models")
        return httpx2.Response(200, json={"data": [{"id": listing["model"]}]})

    registry = AgentRegistry(
        store,
        key_cipher=Fernet(Fernet.generate_key()),
        qwen_base_url=QWEN_BASE,
        compatible_urls=frozenset({"https://models.example/v1"}),
        transport=httpx2.MockTransport(models),
    )
    app = create_app(store, login=login_config, agents=registry)
    with TestClient(
        app, base_url=ORIGIN, follow_redirects=False, headers={"Origin": ORIGIN}
    ) as client:
        yield client, store, requests, listing, registry


def test_qwen_preset_registers_without_inference_and_checks_only_models(
    agent_console, fake_google
):
    client, _, requests, _, _ = agent_console
    assert client.get(API).status_code == 401
    assert client.put(f"{API}/qwen-oci", json={}).status_code == 401
    assert fake_google.finish(client, fake_google.start(client)).status_code == 303

    configuration = client.get(API).json()
    preset = configuration["qwen_preset"]
    assert preset == {
        "id": "qwen-oci",
        "provider": "compatible",
        "base_url": QWEN_BASE,
        "model_id": QWEN_MODEL,
    }
    assert configuration["agents"] == []
    payload = {field: value for field, value in preset.items() if field != "id"}
    assert client.put(f"{API}/qwen-oci", json=payload).status_code == 200
    assert requests == []
    assert client.get(API).json()["agents"][0]["has_api_key"] is False
    assert client.post(f"{API}/qwen-oci/check").json() == {
        "state": "available",
        "model_id": QWEN_MODEL,
    }
    assert len(requests) == 1
    assert str(requests[0].url) == QWEN_BASE + "/models"
    assert "authorization" not in requests[0].headers


@pytest.mark.parametrize(
    ("provider", "base_url", "model_id"),
    [
        ("openai", "https://api.openai.com/v1", "example-gpt"),
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-example",
        ),
        ("compatible", "https://models.example/v1", "example-llm"),
    ],
)
def test_provider_credentials_are_encrypted_and_stay_at_the_selected_endpoint(
    agent_console,
    fake_google,
    provider,
    base_url,
    model_id,
):
    client, store, requests, listing, _ = agent_console
    assert fake_google.finish(client, fake_google.start(client)).status_code == 303
    agent = f"{API}/test-agent"
    payload = {"provider": provider, "model_id": model_id, "api_key": KEY}
    if provider == "compatible":
        payload["base_url"] = base_url
    reply = client.put(agent, json=payload)
    assert reply.status_code == 200
    assert reply.json()["base_url"] == base_url
    assert reply.json()["has_api_key"] is True and KEY not in reply.text
    with store.connection() as db:
        ciphertext = db.execute("SELECT api_key_encrypted FROM agents").fetchone()[0]
    assert KEY.encode() not in ciphertext
    assert (
        client.put(
            agent, json={k: v for k, v in payload.items() if k != "api_key"}
        ).status_code
        == 200
    )
    assert KEY not in client.get(API).text
    listing["model"] = model_id
    assert client.post(f"{agent}/check").json()["state"] == "available"
    assert str(requests[-1].url) == base_url + "/models"
    assert requests[-1].headers["authorization"] == f"Bearer {KEY}"


def test_only_operator_can_change_trusted_targets_and_secrets(
    agent_console, fake_google
):
    client, _, requests, _, _ = agent_console
    assert fake_google.finish(client, fake_google.start(client)).status_code == 303
    agent = f"{API}/test-agent"
    ready = {"provider": "openai", "model_id": "example", "api_key": KEY}
    assert (
        client.put(
            agent, json=ready, headers={"Origin": "https://outside.example"}
        ).status_code
        == 403
    )
    for invalid in (
        ready | {"base_url": "https://untrusted.example/v1"},
        ready | {"provider": "compatible", "base_url": "http://169.254.169.254"},
        ready | {"provider": "compatible", "base_url": QWEN_BASE},
    ):
        reply = client.put(agent, json=invalid)
        assert reply.status_code == 422 and KEY not in reply.text
    assert client.put(agent, json=ready).status_code == 200
    missing_key = {"provider": "gemini", "model_id": "gemini-example"}
    assert client.put(agent, json=missing_key).status_code == 422
    assert client.get(API).json()["agents"][0]["provider"] == "openai"
    assert not requests


def test_saved_custom_url_is_rechecked_before_network_access(
    agent_console, fake_google
):
    client, store, requests, _, _ = agent_console
    assert fake_google.finish(client, fake_google.start(client)).status_code == 303
    assert (
        client.put(
            f"{API}/qwen-oci",
            json={
                "provider": "compatible",
                "base_url": QWEN_BASE,
                "model_id": QWEN_MODEL,
            },
        ).status_code
        == 200
    )
    with pytest.raises(ValueError, match="agent_base_url_unapproved"):
        AgentRegistry(store).check("qwen-oci")
    assert not requests
