import { api, sourceOf } from "../api.js";
import { describe } from "../messages.js";
import { h, icon, badge, sourceTag, formatTime, relative, emptyState, withLock, setStatus } from "../ui.js";

const TABS = [
  ["play", "Play 수집"],
  ["agents", "분석 에이전트"],
  ["policy", "이슈 정책"],
  ["integrations", "GitHub · Discord"],
];
const PROVIDERS = { openai: "OpenAI", gemini: "Gemini", compatible: "OpenAI 호환 서버" };

function section(title, description, ...children) {
  return h("section", { class: "settings-block" },
    h("header", {}, h("h3", {}, title), description && h("p", { class: "muted" }, description)),
    ...children);
}

function row(label, value) {
  return h("div", { class: "kv-row" }, h("span", {}, label), h("strong", {}, value));
}

// ---------- Play ----------
async function renderPlay(body, ctx) {
  const mocked = sourceOf() === "mock";
  const status = h("p", { class: "inline-status", role: "status" });
  const check = h("button", { type: "button", class: "btn btn-primary" }, "조회 권한 확인");
  let play;
  try {
    play = await api.play();
  } catch (error) {
    if (ctx.authLost(error)) return;
    body.replaceChildren(emptyState("Play 연결 상태를 불러오지 못했습니다", describe(error)));
    return;
  }
  check.addEventListener("click", () => withLock(check, async () => {
    setStatus(status, "Play Developer Reporting API에 한 페이지 조회 중…");
    try {
      const result = await api.playCheck();
      setStatus(status, result.package_name + " 조회 권한이 확인되었습니다. 조회 결과가 0건이어도 권한은 정상입니다.", "ok");
    } catch (error) {
      if (!ctx.authLost(error)) setStatus(status, describe(error), "bad");
    }
  }));
  body.replaceChildren(
    section("Play 크래시 수집", "수집 워커의 서비스 계정으로 Play Developer Reporting API를 조회합니다.",
      h("div", { class: "kv-list" },
        row("앱 패키지", h("span", { class: "mono" }, play.package_name)),
        row("서비스 계정 자격 증명", "서버에서 관리"),
        row("마지막 실제 수집 성공", play.last_play_success_at
          ? formatTime(play.last_play_success_at, { full: true }) + " KST (" + relative(play.last_play_success_at) + ")"
          : "아직 수집 성공 기록 없음"),
      ),
      mocked && h("div", { class: "actions" }, check, sourceTag("mock")),
      mocked && status,
    ),
    h("div", { class: "notice subtle" },
      "서비스 계정 JSON의 웹 등록·교체 방식은 아직 정하지 않았습니다. 권한이 거부되면 Play Console 관리자가 서비스 계정에 별무리 앱 읽기 권한을 부여했는지 확인하세요.",
      " ", h("a", { href: "https://play.google.com/console/", target: "_blank", rel: "noopener" }, "Play Console 열기")),
  );
}

// ---------- Agents ----------
async function renderAgents(body, ctx) {
  let data;
  try {
    data = await api.agents();
  } catch (error) {
    if (ctx.authLost(error)) return;
    body.replaceChildren(emptyState("분석 에이전트를 불러오지 못했습니다", describe(error)));
    return;
  }
  const checks = new Map();
  const list = h("ul", { class: "agent-list" });
  const listStatus = h("p", { class: "inline-status", role: "status" });

  // Form
  const field = (label, input, hint) => h("div", { class: "form-field" }, h("label", { for: input.id }, label), input, hint && h("small", { class: "muted" }, hint));
  const id = h("input", { id: "agent-id", type: "text", maxlength: "48", pattern: "[a-z0-9][a-z0-9\\-]{0,47}", autocomplete: "off", spellcheck: "false", placeholder: "예: analysis-openai", required: true });
  const provider = h("select", { id: "agent-provider" }, Object.entries(PROVIDERS).map(([value, label]) => h("option", { value }, label)));
  const model = h("input", { id: "agent-model", type: "text", maxlength: "200", autocomplete: "off", spellcheck: "false", required: true });
  const base = h("input", { id: "agent-base", type: "url", maxlength: "300", autocomplete: "off", spellcheck: "false", placeholder: "https://" });
  const key = h("input", { id: "agent-key", type: "password", maxlength: "1024", autocomplete: "new-password", spellcheck: "false" });
  const baseField = field("Base URL", base, "서버에서 허용한 주소만 저장할 수 있습니다.");
  const keyField = field("API 키", key);
  const hint = h("p", { class: "muted small" });
  const save = h("button", { type: "submit", class: "btn btn-primary" }, "에이전트 등록");
  const reset = h("button", { type: "button", class: "btn btn-ghost", hidden: true }, "새 에이전트");
  const formTitle = h("h3", {}, "새 에이전트");
  const formStatus = h("p", { class: "inline-status", role: "status" });
  let editing = null;

  const renderFields = () => {
    const compatible = provider.value === "compatible";
    const plainHttp = compatible && base.value.trim().startsWith("http:");
    const hasKey = editing?.has_api_key && editing.provider === provider.value
      && (!compatible || editing.base_url === base.value.trim().replace(/\/+$/, ""));
    baseField.hidden = !compatible;
    base.required = compatible;
    keyField.hidden = !data.api_key_storage_ready || plainHttp;
    key.disabled = keyField.hidden;
    key.required = !compatible && !hasKey;
    key.placeholder = hasKey ? "저장된 키 유지 (변경할 때만 입력)" : "";
    if (key.disabled) key.value = "";
    save.disabled = !data.api_key_storage_ready && !compatible && !hasKey;
    hint.textContent = !data.api_key_storage_ready && !compatible ? "서버에 API 키 암호화 설정이 필요합니다."
      : plainHttp ? "HTTP 주소에는 API 키를 저장하지 않습니다."
      : "저장할 때 추론을 호출하지 않습니다. 키는 서버에 암호화해 보관하며 다시 표시하지 않습니다.";
  };

  const fill = (agent = null, { preset = false } = {}) => {
    editing = preset ? null : agent;
    id.value = agent?.id || "";
    id.readOnly = Boolean(editing);
    provider.value = agent?.provider || "openai";
    model.value = agent?.model_id || "";
    base.value = agent?.base_url || "";
    key.value = "";
    reset.hidden = !agent;
    formTitle.textContent = editing ? editing.id + " 편집" : preset ? "Qwen 프리셋" : "새 에이전트";
    save.textContent = editing ? "설정 저장" : "에이전트 등록";
    formStatus.textContent = "";
    renderFields();
  };

  const drawList = () => {
    if (!data.agents.length) {
      list.replaceChildren(h("li", { class: "agent-empty" }, "등록된 에이전트가 없습니다."));
      return;
    }
    list.replaceChildren(...data.agents.map((agent) => {
      const result = checks.get(agent.id);
      const catalog = !result ? badge("모델 목록 미확인", "idle")
        : result.error ? badge("확인 실패", "bad")
        : result.state === "available" ? badge("모델 목록에 있음", "ok") : badge("모델 없음", "warn");
      const checkBtn = h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": agent.id + " 모델 목록 확인" }, "모델 목록 확인");
      checkBtn.addEventListener("click", () => withLock(checkBtn, async () => {
        setStatus(listStatus, agent.id + " 모델 목록 확인 중…");
        try {
          const outcome = await api.agentCheck(agent.id);
          checks.set(agent.id, outcome);
          setStatus(listStatus, outcome.state === "available" ? outcome.model_id + " 모델이 목록에 있습니다." : outcome.model_id + " 모델이 목록에 없습니다. 모델 ID를 확인해 주세요.", outcome.state === "available" ? "ok" : "warn");
        } catch (error) {
          if (ctx.authLost(error)) return;
          checks.set(agent.id, { error: error.code });
          setStatus(listStatus, describe(error), "bad");
        }
        drawList();
      }));
      return h("li", {},
        h("div", { class: "agent-main" },
          h("strong", {}, agent.id),
          h("span", { class: "muted small" }, PROVIDERS[agent.provider] + " · ", h("span", { class: "mono" }, agent.model_id)),
          agent.provider === "compatible" && h("span", { class: "muted small mono" }, agent.base_url),
        ),
        h("div", { class: "agent-states" },
          catalog,
          badge("추론 상태 API 없음", "idle"),
          agent.has_api_key ? badge("키 등록됨", "ok") : agent.provider !== "compatible" && badge("키 없음", "warn"),
        ),
        h("div", { class: "agent-actions" },
          h("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => { fill(agent); model.focus(); } }, "편집"),
          checkBtn),
      );
    }));
  };

  provider.addEventListener("change", () => { key.value = ""; renderFields(); });
  base.addEventListener("input", () => { key.value = ""; renderFields(); });
  reset.addEventListener("click", () => { fill(); id.focus(); });

  const form = h("form", { class: "agent-form", onsubmit: (event) => {
    event.preventDefault();
    withLock(save, async () => {
      const payload = { provider: provider.value, model_id: model.value.trim() };
      if (provider.value === "compatible") payload.base_url = base.value.trim();
      if (!key.disabled && key.value.trim()) payload.api_key = key.value.trim();
      key.value = "";
      setStatus(formStatus, "저장 중…");
      try {
        const saved = await api.agentSave(id.value.trim(), payload);
        data = await api.agents();
        checks.delete(saved.id);
        drawList();
        fill(data.agents.find((agent) => agent.id === saved.id) || saved);
        setStatus(formStatus, saved.id + " 설정을 저장했습니다. 모델 목록 확인으로 연결을 점검하세요.", "ok");
      } catch (error) {
        if (!ctx.authLost(error)) setStatus(formStatus, describe(error), "bad");
      } finally {
        renderFields();
      }
    });
  } },
    h("header", { class: "row-between" }, formTitle,
      data.qwen_preset && h("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => {
        const existing = data.agents.find((agent) => agent.id === data.qwen_preset.id);
        existing ? fill(existing) : fill(data.qwen_preset, { preset: true });
        model.focus();
      } }, "OCI Qwen 프리셋 불러오기")),
    h("div", { class: "form-grid" },
      field("등록 이름", id, "영문 소문자, 숫자, 하이픈"),
      field("제공자", provider),
      field("모델 ID", model),
      baseField,
      keyField,
    ),
    hint,
    h("div", { class: "actions" }, save, reset),
    formStatus,
  );

  fill();
  drawList();
  body.replaceChildren(
    section("등록된 에이전트", "모델 목록 확인은 제공자의 /models 응답에서 등록 모델을 찾는 점검이며, 실제 추론 성공 여부와는 별개입니다.",
      h("div", { class: "actions-top" }, sourceOf("agents") === "mock" && sourceTag("mock")),
      list, listStatus),
    h("section", { class: "settings-block" }, form),
  );
}

// ---------- GitHub & Discord ----------
async function renderIntegrations(body, ctx) {
  let data;
  try {
    data = await api.integrations();
  } catch (error) {
    if (ctx.authLost(error)) return;
    body.replaceChildren(emptyState("서비스 연결 상태를 불러오지 못했습니다", describe(error)));
    return;
  }

  // GitHub
  const ghStatus = h("p", { class: "inline-status", role: "status" });
  const ghCheck = h("button", { type: "button", class: "btn btn-primary", disabled: data.github.state !== "configured" }, "이슈 쓰기 권한 확인");
  if (data.github.state !== "configured") setStatus(ghStatus, describe("github_app_unconfigured"), "warn");
  ghCheck.addEventListener("click", () => withLock(ghCheck, async () => {
    setStatus(ghStatus, "설치 토큰을 발급해 권한을 확인하는 중…");
    try {
      const result = await api.githubCheck();
      setStatus(ghStatus, result.repository + " · 이슈 쓰기 권한이 확인되었습니다.", "ok");
    } catch (error) {
      if (!ctx.authLost(error)) setStatus(ghStatus, describe(error), "bad");
    }
  }));

  // Discord
  const dcSummary = h("div", { class: "kv-list" });
  const dcStatus = h("p", { class: "inline-status", role: "status" });
  const url = h("input", { id: "webhook-url", type: "password", autocomplete: "off", spellcheck: "false", required: true, placeholder: "https://discord.com/api/webhooks/…" });
  const dcSave = h("button", { type: "submit", class: "btn btn-primary" }, "등록");
  const dcTest = h("button", { type: "button", class: "btn btn-ghost" }, "테스트 메시지 보내기");
  const dcForm = h("form", { class: "stack-sm" }, h("label", { for: "webhook-url" }, "수신 웹훅 URL"), h("div", { class: "input-row" }, url, dcSave),
    h("small", { class: "muted" }, "저장 후 입력란을 비웁니다. URL은 서버에 암호화해 보관하며 화면에 다시 표시하지 않습니다."));

  const drawDiscord = (discord) => {
    const usable = discord.state !== "unconfigured" && discord.state !== "unavailable";
    dcForm.hidden = !usable && discord.state !== "unavailable";
    dcTest.hidden = discord.state !== "registered";
    dcSave.textContent = discord.state === "registered" ? "교체" : "등록";
    const stateBadge = {
      registered: badge("등록됨", "ok"), empty: badge("미등록", "warn"),
      unconfigured: badge("서버 설정 필요", "warn"), unavailable: badge("읽기 실패", "bad"),
    }[discord.state] || badge(discord.state, "idle");
    dcSummary.replaceChildren(
      row("상태", stateBadge),
      discord.state === "registered" && row("웹훅 이름", discord.name),
      discord.state === "registered" && discord.updated_at && row("마지막 교체", formatTime(discord.updated_at, { full: true }) + " KST"),
    );
    if (discord.state === "unconfigured") setStatus(dcStatus, describe("discord_storage_unconfigured"), "warn");
    else if (discord.state === "unavailable") setStatus(dcStatus, describe(discord.error) + " 새 URL로 다시 등록할 수 있습니다.", "bad");
    else if (discord.state === "empty") setStatus(dcStatus, "알림을 받을 텍스트 채널에서 웹훅 URL을 복사해 등록하세요.");
  };

  dcForm.addEventListener("submit", (event) => {
    event.preventDefault();
    withLock(dcSave, async () => {
      const value = url.value;
      url.value = "";
      setStatus(dcStatus, "Discord에서 웹훅을 확인하는 중…");
      try {
        const saved = await api.discordSave(value);
        data.discord = { ...saved, updated_at: Date.now() / 1000 };
        drawDiscord(data.discord);
        setStatus(dcStatus, saved.name + " 웹훅을 저장했습니다. 테스트 메시지로 수신을 확인하세요.", "ok");
      } catch (error) {
        if (!ctx.authLost(error)) setStatus(dcStatus, describe(error), "bad");
      }
    });
  });
  dcTest.addEventListener("click", () => withLock(dcTest, async () => {
    setStatus(dcStatus, "테스트 메시지를 보내는 중…");
    try {
      await api.discordTest();
      setStatus(dcStatus, "테스트 메시지를 한 건 보냈습니다. Discord 채널에서 수신을 확인하세요.", "ok");
    } catch (error) {
      if (!ctx.authLost(error)) setStatus(dcStatus, describe(error), "bad");
    }
  }));
  drawDiscord(data.discord);

  const mockTag = sourceOf("integrations") === "mock" && sourceTag("mock");
  body.replaceChildren(
    section("GitHub App", "PetAI 저장소에 설치된 GitHub App이 이슈를 쓸 수 있는지 확인합니다.",
      h("div", { class: "kv-list" },
        row("저장소", h("span", { class: "mono" }, data.github.repository)),
        row("App 자격 증명", data.github.state === "configured" ? badge("서버에 설정됨", "ok") : badge("미설정", "warn"))),
      h("div", { class: "actions" }, ghCheck,
        h("a", { class: "btn btn-ghost", href: "https://github.com/organizations/mornye-minor-gallery/settings/apps", target: "_blank", rel: "noopener" }, "조직의 GitHub Apps", icon("external", 14)),
        mockTag),
      ghStatus),
    section("Discord 알림", "장애 알림을 받을 Discord 텍스트 채널의 수신 웹훅입니다.",
      dcSummary, dcForm, h("div", { class: "actions" }, dcTest, mockTag && sourceTag("mock")), dcStatus),
  );
}

async function renderIssuePolicy(body, ctx) {
  let record;
  try {
    record = await api.issuePolicy();
  } catch (error) {
    if (!ctx.authLost(error)) body.replaceChildren(emptyState(
      "이슈 정책을 불러오지 못했습니다", describe(error),
      h("button", { type: "button", class: "btn", onclick: ctx.refresh }, "다시 시도")));
    return;
  }

  const { policy } = record;
  const enabled = h("input", { id: "issue-enabled", type: "checkbox", role: "switch", checked: policy.enabled });
  const numeric = (id, value) => h("input", {
    id, type: "number", min: 1, max: Number.MAX_SAFE_INTEGER, step: 1, required: true,
    value, inputmode: "numeric",
  });
  const users = numeric("issue-min-users", policy.min_users);
  const limit = numeric("issue-daily-limit", policy.daily_limit);
  const preview = h("button", { type: "button", class: "btn btn-ghost" }, "영향 미리보기");
  const save = h("button", { type: "submit", class: "btn btn-primary" }, "정책 저장");
  const status = h("p", { class: "inline-status", role: "status" });
  const savedAt = h("p", { class: "muted small" }, record.updated_at
    ? "마지막 저장 " + formatTime(record.updated_at, { full: true }) + " KST" : "기본 정책 적용 중");
  const readPolicy = () => ({ enabled: enabled.checked, min_users: users.valueAsNumber, daily_limit: limit.valueAsNumber });
  const field = (input, label, hint) => h("div", { class: "policy-row" },
    h("div", { class: "policy-field-label" }, h("label", { for: input.id }, label),
      h("p", { class: "muted", id: input.id + "-hint" }, hint)),
    input);

  const form = h("form", { class: "policy-form" },
    h("div", { class: "policy-fields" },
      field(enabled, "자동 등록", "새 GitHub 이슈 생성을 제어합니다. 이미 생성된 이슈의 알림은 계속 처리합니다."),
      field(users, "최소 영향 사용자", "같은 기종에서도 Play가 서로 다른 사용자로 집계하면 포함합니다."),
      field(limit, "최근 24시간 신규 등록 상한", "생성 결과를 확인 중인 이슈도 상한에 포함합니다.")),
    h("div", { class: "policy-footer" }, savedAt,
      h("div", { class: "actions" }, preview, save)),
    status);
  for (const input of [enabled, users, limit]) input.setAttribute("aria-describedby", input.id + "-hint");

  const run = (button, action) => withLock(button, async () => {
    const controls = [enabled, users, limit, button === save ? preview : save];
    for (const control of controls) control.disabled = true;
    try {
      await action();
    } catch (error) {
      if (!ctx.authLost(error)) setStatus(status, describe(error), "bad");
    } finally {
      for (const control of controls) control.disabled = false;
    }
  });

  form.addEventListener("input", () => setStatus(status, ""));
  preview.addEventListener("click", () => {
    if (!form.reportValidity()) return;
    const draft = readPolicy();
    run(preview, async () => {
      setStatus(status, "현재 관측 데이터로 계산 중…");
      const result = await api.previewIssuePolicy(draft);
      const cap = Math.min(result.eligible, result.available_slots);
      setStatus(status, "집계 조건에 맞는 초안 " + result.eligible + "건 · 신규 등록 최대 " + cap
        + "건. 워커가 실행될 때 GitHub 중복을 다시 확인합니다.");
    });
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const draft = readPolicy();
    run(save, async () => {
      setStatus(status, "저장 중…");
      record = await api.saveIssuePolicy(draft);
      savedAt.textContent = "마지막 저장 " + formatTime(record.updated_at, { full: true }) + " KST";
      setStatus(status, "정책을 저장했습니다. 다음 발행 워커 실행부터 적용됩니다.", "ok");
    });
  });

  body.replaceChildren(section("이슈 정책", "Play 크래시의 GitHub 자동 등록 기준을 설정합니다.", form));
}

const RENDERERS = { play: renderPlay, agents: renderAgents, policy: renderIssuePolicy, integrations: renderIntegrations };

export async function render(view, ctx, [tab = "play"] = []) {
  if (!Object.hasOwn(RENDERERS, tab)) tab = "play";
  const body = h("div", { class: "settings-body" }, h("div", { class: "skeleton block-skel" }));
  view.replaceChildren(h("div", { class: "settings-layout" },
    h("nav", { class: "settings-nav", "aria-label": "설정 항목" },
      TABS.map(([key, label]) => h("a", {
        href: "#/settings/" + key, class: "settings-link",
        "aria-current": key === tab ? "page" : null,
      }, label, icon("chevron", 13)))),
    body));
  await RENDERERS[tab](body, ctx);
}
