import { buildScenario, mockRun, observationsFrom, offlineSnapshot } from "./mock.js";

const PATHS = {
  session: "./auth/session",
  integrations: "./api/integrations",
  play: "./api/integrations/play",
  agents: "./api/agents",
  health: "./api/health",
  config: "./api/config",
  issuePolicy: "./api/issue-policy",
  runs: "./api/runs",
  incidents: "./api/incidents",
  observations: "./api/observations",
};

const params = new URLSearchParams(location.search);
export const mockScenario = params.has("mock") ? params.get("mock") || "healthy" : null;
const mock = mockScenario ? buildScenario(mockScenario) : null;
export const sourceOf = () => (mockScenario ? "mock" : "live");

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function request(url, options = {}) {
  let reply;
  try {
    reply = await fetch(url, { credentials: "same-origin", ...options });
  } catch {
    throw new ApiError(0, "network_unreachable");
  }
  if (!reply.ok) {
    const body = await reply.json().catch(() => ({}));
    throw new ApiError(reply.status, typeof body.detail === "string" ? body.detail : "request_failed");
  }
  return reply.status === 204 ? null : reply.json();
}

const json = (method, body) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const wait = (ms = 380) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = (value) => (value === null || value === undefined ? value : structuredClone(value));

async function fake(producer, { ms, network = true } = {}) {
  if (!mock) throw new ApiError(405, "preview_only");
  await wait(ms);
  if (network && mock.offline) throw new ApiError(0, "network_unreachable");
  return clone(producer());
}

export const api = {
  issuePolicy() {
    return mockScenario ? fake(() => mock.issuePolicy) : request(PATHS.issuePolicy);
  },
  previewIssuePolicy(policy) {
    if (!mockScenario) return request(PATHS.issuePolicy + "/preview", json("POST", policy));
    return fake(() => ({
      eligible: mock.incidents.filter((item) => !item.github_issue_number
        && item.issue.error_type === "CRASH" && item.issue.affected_users >= policy.min_users).length,
      available_slots: policy.enabled ? policy.daily_limit : 0,
    }));
  },
  saveIssuePolicy(policy) {
    if (!mockScenario) return request(PATHS.issuePolicy, json("PUT", policy));
    return fake(() => {
      mock.issuePolicy = { policy, updated_at: Date.now() / 1000 };
      return mock.issuePolicy;
    });
  },
  async session() {
    if (!mockScenario) return request(PATHS.session);
    await wait(250);
    if (mock.authFailure) throw new ApiError(mock.authFailure.status, mock.authFailure.code);
    return clone(mock.session);
  },
  async logout() {
    if (!mockScenario) return request("./auth/logout", { method: "POST" });
    await wait(200);
    mock.authFailure = { status: 401, code: "operator_login_required" };
    return null;
  },

  integrations() {
    return mockScenario ? fake(() => mock.integrations) : request(PATHS.integrations);
  },
  githubCheck() {
    if (!mockScenario) return request(PATHS.integrations + "/github/check", { method: "POST" });
    return fake(() => ({ state: "ready", repository: mock.integrations.github.repository }), { ms: 900 });
  },
  discordSave(webhookUrl) {
    if (!mockScenario) return request(PATHS.integrations + "/discord", json("PUT", { webhook_url: webhookUrl }));
    return fake(() => {
      if (!/^https:\/\/discord\.com\/api\/(v10\/)?webhooks\/\d{17,20}\/[\w-]{1,200}$/.test(webhookUrl.trim())) {
        throw new ApiError(422, "discord_webhook_url_invalid");
      }
      mock.integrations.discord = { state: "registered", name: "별무리 운영 알림", updated_at: Date.now() / 1000 };
      return { state: "registered", name: "별무리 운영 알림" };
    }, { ms: 900 });
  },
  discordTest() {
    if (!mockScenario) return request(PATHS.integrations + "/discord/test", { method: "POST" });
    return fake(() => ({ state: "sent" }), { ms: 900 });
  },

  play() {
    return mockScenario ? fake(() => ({
      package_name: mock.play.package_name,
      last_play_success_at: mock.healthFrom(mock).last_play_success_at,
    })) : request(PATHS.play);
  },
  playCheck() {
    return fake(() => {
      if (mock.playCheck) throw new ApiError(mock.playCheck.status, mock.playCheck.code);
      return { state: "ready", package_name: mock.play.package_name };
    }, { ms: 1100 });
  },

  agents() {
    return mockScenario ? fake(() => mock.agents) : request(PATHS.agents);
  },
  agentSave(id, payload) {
    if (!mockScenario) return request(PATHS.agents + "/" + encodeURIComponent(id), json("PUT", payload));
    return fake(() => {
      if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) throw new ApiError(422, "agent_id_invalid");
      const prior = mock.agents.agents.find((agent) => agent.id === id);
      const saved = {
        id,
        provider: payload.provider,
        base_url: payload.base_url || (payload.provider === "openai" ? "https://api.openai.com/v1" : "https://generativelanguage.googleapis.com/v1beta/openai"),
        model_id: payload.model_id,
        has_api_key: Boolean(payload.api_key) || Boolean(prior?.has_api_key),
      };
      mock.agents.agents = [...mock.agents.agents.filter((agent) => agent.id !== id), saved].sort((a, b) => a.id.localeCompare(b.id));
      return saved;
    }, { ms: 700 });
  },
  agentCheck(id) {
    if (!mockScenario) return request(PATHS.agents + "/" + encodeURIComponent(id) + "/check", { method: "POST" });
    return fake(() => {
      const agent = mock.agents.agents.find((item) => item.id === id);
      return { state: agent.model_id.startsWith("qwen") ? "available" : "model_not_found", model_id: agent.model_id };
    }, { ms: 1000 });
  },

  health() {
    return mockScenario ? fake(() => mock.healthFrom(mock)) : request(PATHS.health);
  },
  config() {
    return mockScenario ? fake(() => mock.config) : request(PATHS.config);
  },
  patchConfig(patch) {
    return fake(() => Object.assign(mock.config, patch), { ms: 500 });
  },
  runs() {
    return mockScenario ? fake(() => mock.runs.slice(0, 20)) : request(PATHS.runs);
  },
  requestRun() {
    return fake(() => mockRun(mock, mock.session.subject), { ms: 400 });
  },
  getRun(id) {
    return fake(() => {
      const found = mock.runs.find((item) => item.id === id);
      if (!found) throw new ApiError(404, "run_not_found");
      return found;
    }, { ms: 150 });
  },
  incidents() {
    return mockScenario ? fake(() => mock.incidents) : request(PATHS.incidents);
  },
  observations() {
    return mockScenario ? fake(() => observationsFrom(mock)) : request(PATHS.observations);
  },
  async latestBuild() {
    if (mockScenario) {
      if (mockScenario === "catalog-failed") throw new ApiError(503, "build_catalog_unavailable");
      return fake(() => ({ release: "preview-build-inputs-v1", created_at: "2026-11-23T08:00:00Z" }));
    }
    const catalog = await request("/build-assets/catalog.json", {
      signal: AbortSignal.timeout(8000),
    });
    if (!Array.isArray(catalog?.releases) || catalog.releases.some((release) =>
      typeof release?.release !== "string" || !Number.isFinite(Date.parse(release.created_at)))) {
      throw new ApiError(502, "build_catalog_invalid");
    }
    const latest = catalog.releases.reduce((prior, candidate) => {
      if (prior === null) return candidate;
      const order = Date.parse(candidate.created_at) - Date.parse(prior.created_at);
      return order > 0 || (order === 0 && candidate.release > prior.release) ? candidate : prior;
    }, null);
    return latest ? { release: latest.release, created_at: latest.created_at } : null;
  },
};

// Last confirmed overview values (status only, no credentials) for the offline view.
const SNAPSHOT_KEY = "byeolmuri-ops.dashboard";
export function saveSnapshot(snapshot) {
  if (mockScenario) return;
  try {
    sessionStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...snapshot, at: Date.now() / 1000 }));
  } catch { /* storage unavailable */ }
}
export function loadSnapshot() {
  if (mockScenario) return mockScenario === "offline" ? offlineSnapshot() : null;
  try {
    return JSON.parse(sessionStorage.getItem(SNAPSHOT_KEY));
  } catch {
    return null;
  }
}
export function clearSnapshot() {
  if (mockScenario) return;
  try { sessionStorage.removeItem(SNAPSHOT_KEY); } catch { /* storage unavailable */ }
}

const SESSION_MARK = "byeolmuri-ops.had-session";
export function markSession(active) {
  if (mockScenario) return;
  try {
    if (active) sessionStorage.setItem(SESSION_MARK, "1");
    else sessionStorage.removeItem(SESSION_MARK);
  } catch { /* storage unavailable */ }
}
export function hadSession() {
  if (mockScenario) return Boolean(mock.authFailure?.expired);
  try { return sessionStorage.getItem(SESSION_MARK) === "1"; } catch { return false; }
}
