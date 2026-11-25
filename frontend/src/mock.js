// Synthetic responses for screens whose /ops/ contracts do not exist yet, and a
// full offline preview via ?mock=<scenario>. Every value here is fabricated.

const now = () => Date.now() / 1000;
const iso = (secondsAgo) => new Date((now() - secondsAgo) * 1000).toISOString();
const hourAligned = (secondsAgo) => {
  const date = new Date((now() - secondsAgo) * 1000);
  date.setUTCMinutes(0, 0, 0);
  return date.toISOString();
};

export const SCENARIOS = {
  healthy: "정상 · 최근 수집 성공",
  empty: "수집 성공 · 결과 0건",
  never: "아직 수집하지 않음",
  stale: "마지막 성공이 오래됨",
  failed: "최근 수집 실패",
  running: "수집 실행 중",
  degraded: "Redis 장애 · 발행 대기 적체",
  "catalog-failed": "빌드 카탈로그 장애",
  offline: "서버 연결 불가",
  expired: "세션 만료",
  denied: "Google 계정 확인 실패",
  unconfigured: "서버 로그인 설정 미완료",
};

function run(id, { state, ago, duration = 18, count = null, error = null, source = "play", by = "timer", lookback = 24 }) {
  const requested = now() - ago;
  const started = state === "queued" ? null : requested + 2;
  const finished = state === "succeeded" || state === "failed" ? started + duration : null;
  return {
    id,
    requested_by: by,
    state,
    source: state === "queued" ? null : source,
    requested_at: requested,
    started_at: started,
    heartbeat_at: state === "running" ? now() - 3 : finished,
    finished_at: finished,
    window_start: state === "succeeded" ? hourAligned(ago + lookback * 3600) : null,
    window_end: state === "succeeded" ? hourAligned(ago) : null,
    issue_count: state === "succeeded" ? count : null,
    error,
  };
}

function incidents(windowAgo) {
  const start = hourAligned(windowAgo + 24 * 3600);
  const end = hourAligned(windowAgo);
  const base = (id, extra) => ({
    issue: {
      play_id: "apps/com.byeolmuri.app/" + id,
      error_type: "CRASH",
      cause: null,
      location: null,
      report_count: 0,
      affected_users: 0,
      last_report_at: null,
      issue_url: "https://example.invalid/play/" + id,
      version_code: 14,
      ...extra,
    },
    github_issue_number: null,
    window_start: start,
    window_end: end,
  });
  return [
    { ...base("synthetic-568", {
      cause: "SIGSEGV", location: "LiteRtExternalLiteRtBufferContextGetRunOptions",
      report_count: 8, affected_users: 6, last_report_at: iso(windowAgo + 1800),
    }), github_issue_number: 568 },
    base("synthetic-571", {
      cause: "java.lang.IllegalStateException", location: "com.unity3d.player.UnityPlayerActivity.onResume",
      report_count: 5, affected_users: 4, last_report_at: iso(windowAgo + 5400),
    }),
    base("synthetic-574", {
      error_type: "ANR", cause: "Input dispatching timed out", location: "com.byeolmuri.app.MainActivity",
      report_count: 3, affected_users: 3, last_report_at: iso(windowAgo + 9000), version_code: 13,
    }),
    // Collected by an earlier run: its window differs, so totals must not be summed.
    { ...base("synthetic-560", {
      cause: "SIGABRT", location: "libgemma.so", report_count: 2, affected_users: 1,
      last_report_at: iso(windowAgo + 2 * 86400), version_code: 12,
    }), window_start: hourAligned(windowAgo + 4 * 86400), window_end: hourAligned(windowAgo + 3 * 86400), github_issue_number: 552 },
  ];
}

function healthFrom(state) {
  const runs = state.runs;
  const playSuccess = runs.filter((r) => r.state === "succeeded" && r.source === "play")
    .reduce((max, r) => Math.max(max, r.finished_at), 0) || null;
  const lastSuccess = runs.filter((r) => r.state === "succeeded").sort((a, b) => b.finished_at - a.finished_at)[0] || null;
  const stale = playSuccess === null || now() - playSuccess >= 3600;
  const backlogStale = state.oldest_pending_at !== null && now() - state.oldest_pending_at >= 900;
  const degraded = state.redis !== "ready" || state.publish_error !== null || backlogStale || (state.config.collection_enabled && stale);
  return {
    collection_enabled: state.config.collection_enabled,
    last_successful_collection: lastSuccess,
    last_play_success_at: playSuccess,
    last_run: runs[0] || null,
    pending_events: state.pending_events,
    oldest_pending_at: state.oldest_pending_at,
    publish_error: state.publish_error,
    status: degraded ? "degraded" : "ok",
    redis: state.redis,
    play_collection_stale: stale,
  };
}

export function buildScenario(name) {
  const state = {
    name,
    session: { subject: "mock-operator", email: "operator@example.com" },
    authFailure: null,
    offline: false,
    config: { collection_enabled: true, lookback_hours: 24 },
    issuePolicy: { policy: { enabled: true, min_users: 2, daily_limit: 2 }, updated_at: null },
    redis: "ready",
    pending_events: 0,
    oldest_pending_at: null,
    publish_error: null,
    runs: [],
    incidents: [],
    integrations: {
      github: { state: "configured", repository: "mornye-minor-gallery/PetAI" },
      discord: { state: "registered", name: "별무리 운영 알림", updated_at: now() - 3 * 86400 },
    },
    play: { package_name: "com.byeolmuri.app" },
    playCheck: { status: 422, code: "play_http_403" },
    agents: {
      agents: [{ id: "qwen-oci", provider: "compatible", base_url: "https://qwen.example.invalid/v1", model_id: "qwen3.8-flash-next-iq3_xxs", has_api_key: false }],
      qwen_preset: { id: "qwen-oci", provider: "compatible", base_url: "https://qwen.example.invalid/v1", model_id: "qwen3.8-flash-next-iq3_xxs" },
      api_key_storage_ready: true,
    },
    healthFrom,
  };

  const history = (firstAgo) => [
    run("r-" + 1, { state: "succeeded", ago: firstAgo + 3600, count: 4 }),
    run("r-" + 2, { state: "succeeded", ago: firstAgo + 7200, count: 4 }),
    run("r-" + 3, { state: "failed", ago: firstAgo + 10800, duration: 4, error: "play_http_429" }),
    run("r-" + 4, { state: "succeeded", ago: firstAgo + 14400, count: 3, by: "mock-operator" }),
  ];

  switch (name) {
    case "empty":
      state.runs = [run("r-0", { state: "succeeded", ago: 600, count: 0 }), ...history(600)];
      break;
    case "never":
      state.runs = [];
      state.config.collection_enabled = false;
      break;
    case "stale":
      state.runs = [run("r-0", { state: "succeeded", ago: 3 * 3600 + 300, count: 4 }), ...history(3 * 3600 + 300)];
      state.incidents = incidents(3 * 3600 + 300);
      break;
    case "failed":
      state.runs = [
        run("r-0", { state: "failed", ago: 900, duration: 3, error: "play_http_403" }),
        run("r-00", { state: "failed", ago: 4500, duration: 3, error: "play_http_403" }),
        run("r-1", { state: "succeeded", ago: 2 * 86400, count: 4 }),
      ];
      state.incidents = incidents(2 * 86400);
      break;
    case "running":
      state.runs = [run("r-0", { state: "running", ago: 20 }), ...history(1200)];
      state.incidents = incidents(1200);
      break;
    case "degraded":
      state.runs = [run("r-0", { state: "succeeded", ago: 900, count: 4 }), ...history(900)];
      state.incidents = incidents(900);
      state.redis = "unavailable";
      state.pending_events = 7;
      state.oldest_pending_at = now() - 2400;
      state.publish_error = "ConnectionError";
      break;
    case "offline":
      state.offline = true;
      break;
    case "expired":
      state.authFailure = { status: 401, code: "operator_login_required", expired: true };
      break;
    case "denied":
      state.authFailure = { status: 403, code: "google_identity_unverified" };
      break;
    case "unconfigured":
      state.authFailure = { status: 503, code: "google_login_unconfigured" };
      break;
    default:
      state.runs = [run("r-0", { state: "succeeded", ago: 720, count: 4 }), ...history(720)];
      state.incidents = incidents(720);
  }
  return state;
}

export function observationsFrom(state) {
  const latest = state.runs.filter((item) => item.state === "succeeded" && item.source === "play")
    .sort((a, b) => b.finished_at - a.finished_at)[0];
  if (!latest) return { run: null, incidents: null };
  return {
    run: latest,
    incidents: state.incidents.filter((item) => item.issue.error_type === "CRASH"
      && item.window_start === latest.window_start && item.window_end === latest.window_end),
  };
}

// A plausible snapshot for the offline scenario's "last confirmed values".
export function offlineSnapshot() {
  const reference = buildScenario("healthy");
  return {
    at: now() - 25 * 60,
    health: healthFrom(reference),
    observations: observationsFrom(reference),
  };
}

export function mockRun(state, by) {
  const created = run("r-" + Math.random().toString(36).slice(2, 8), { state: "queued", ago: 0, by });
  state.runs.unshift(created);
  const advance = (patch, delay) => setTimeout(() => Object.assign(created, patch()), delay);
  advance(() => ({ state: "running", source: "play", started_at: now(), heartbeat_at: now() }), 1200);
  if (state.name === "failed") {
    advance(() => ({ state: "failed", finished_at: now(), error: "play_http_403" }), 3200);
  } else {
    const count = state.incidents.length;
    advance(() => ({
      state: "succeeded", finished_at: now(), issue_count: count,
      window_start: hourAligned(state.config.lookback_hours * 3600), window_end: hourAligned(0),
    }), 3600);
  }
  return created;
}
