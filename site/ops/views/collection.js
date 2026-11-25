import { api, sourceOf } from "../api.js";
import { describe } from "../messages.js";
import { h, badge, sourceTag, timeEl, formatTime, formatWindow, number, emptyState, withLock, setStatus } from "../ui.js";
import { RUN_STATES, playFreshness } from "./overview.js";

const LOOKBACK = [1, 3, 6, 12, 24, 48, 72, 168];
const POLL_MS = 5000;

function duration(run) {
  if (!run.started_at) return "—";
  const end = run.finished_at || Date.now() / 1000;
  const seconds = Math.max(0, Math.round(end - run.started_at));
  return seconds < 60 ? seconds + "초" : Math.floor(seconds / 60) + "분 " + (seconds % 60) + "초";
}

function runResult(run) {
  if (run.state === "succeeded") return run.issue_count === 0 ? h("span", { class: "muted" }, "0건") : number.format(run.issue_count) + "건";
  if (run.state === "failed") return h("span", { class: "tone-bad" }, describe(run.error));
  return h("span", { class: "muted" }, run.state === "running" ? "Play 조회 중…" : "실행 대기");
}

function stepper(run) {
  const order = ["queued", "running", run.state === "failed" ? "failed" : "succeeded"];
  const reached = order.indexOf(run.state);
  return h("ol", { class: "stepper", "aria-label": "수집 진행 상태" },
    order.map((step, index) => {
      const [label, tone] = RUN_STATES[step];
      const status = index < reached ? "done" : index === reached ? "current" : "todo";
      return h("li", { class: "step step-" + status + (index === reached ? " tone-" + tone : ""), "aria-current": index === reached ? "step" : null }, label);
    }));
}

export async function render(view, ctx) {
  const mocked = sourceOf() === "mock";
  const banner = h("div", { class: "notice" },
    mocked
      ? "모의 미리보기에서는 예약 설정 변경과 수집 요청을 연습할 수 있습니다."
      : "운영 화면에서 예약 설정과 실행 내역을 조회할 수 있습니다. 수집 설정 변경과 수동 실행은 준비 중입니다.");

  const scheduleBody = h("div", { class: "loading-block" }, h("div", { class: "skeleton line-skel" }));
  const nowBody = h("div");
  const historyBody = h("div", { class: "loading-block" }, h("div", { class: "skeleton table-skel" }));

  view.replaceChildren(
    banner,
    h("div", { class: "two-col" },
      h("section", { class: "panel" }, h("header", { class: "panel-head" }, h("h2", {}, "예약 수집"), mocked && sourceTag("mock")), scheduleBody),
      h("section", { class: "panel" }, h("header", { class: "panel-head" }, h("h2", {}, "지금 수집"), mocked && sourceTag("mock")), nowBody),
    ),
    h("section", { class: "panel" }, h("header", { class: "panel-head" }, h("h2", {}, "최근 실행"), mocked && sourceTag("mock")), historyBody),
  );

  let timer = null;
  let disposed = false;

  const drawHistory = (runs) => {
    const next = runs.length
      ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
          h("thead", {}, h("tr", {},
            ["상태", "요청", "구분", "소요", "조회 구간", "결과"].map((label) => h("th", { scope: "col" }, label)))),
          h("tbody", {}, runs.map((run) => {
            const [label, tone] = RUN_STATES[run.state] || [run.state, "idle"];
            return h("tr", {},
              h("td", {}, badge(label, tone)),
              h("td", {}, timeEl(run.requested_at)),
              h("td", {}, run.requested_by === "timer" ? "예약" : "수동"),
              h("td", {}, duration(run)),
              h("td", { class: "small" }, formatWindow(run.window_start, run.window_end)),
              h("td", { class: "col-result" }, runResult(run)),
            );
          }))))
      : emptyState("실행 기록이 없습니다", "수집이 실행되면 최근 기록이 표시됩니다.");
    historyBody.replaceChildren(next);
  };

  const loadHistory = async () => {
    try {
      drawHistory(await api.runs());
    } catch (error) {
      if (!ctx.authLost(error)) historyBody.replaceChildren(emptyState("실행 기록을 불러오지 못했습니다", describe(error)));
    }
  };

  // Schedule
  try {
    const [config, health] = await Promise.all([api.config(), api.health()]);
    const fresh = playFreshness(health);
    const status = h("p", { class: "inline-status", role: "status" });
    const toggle = h("button", {
      type: "button", class: "switch", role: "switch", "aria-checked": String(config.collection_enabled), "aria-label": "예약 수집",
      disabled: !mocked,
    }, h("span", { class: "switch-thumb" }));
    const lookback = h("select", { id: "lookback", "aria-label": "조회 범위", disabled: !mocked },
      LOOKBACK.map((hours) => h("option", { value: hours, selected: hours === config.lookback_hours }, hours < 24 ? hours + "시간" : hours / 24 + "일 (" + hours + "시간)")));
    if (!LOOKBACK.includes(config.lookback_hours)) lookback.prepend(h("option", { value: config.lookback_hours, selected: true }, config.lookback_hours + "시간"));
    const saveLookback = h("button", { type: "submit", class: "btn btn-ghost", disabled: true }, "범위 저장");
    lookback.addEventListener("change", () => { saveLookback.disabled = Number(lookback.value) === config.lookback_hours; });

    toggle.addEventListener("click", () => withLock(toggle, async () => {
      const next = toggle.getAttribute("aria-checked") !== "true";
      setStatus(status, "저장 중…");
      try {
        const saved = await api.patchConfig({ collection_enabled: next });
        config.collection_enabled = saved.collection_enabled;
        toggle.setAttribute("aria-checked", String(saved.collection_enabled));
        setStatus(status, saved.collection_enabled ? "예약 수집을 켰습니다." : "예약 수집을 껐습니다. 수동 수집도 실행되지 않습니다.", saved.collection_enabled ? "ok" : "warn");
      } catch (error) {
        if (!ctx.authLost(error)) setStatus(status, describe(error), "bad");
      }
    }));

    const form = h("form", { class: "inline-form", onsubmit: (event) => {
      event.preventDefault();
      if (!mocked) return;
      withLock(saveLookback, async () => {
        setStatus(status, "저장 중…");
        try {
          const saved = await api.patchConfig({ lookback_hours: Number(lookback.value) });
          config.lookback_hours = saved.lookback_hours;
          setStatus(status, "조회 범위를 " + saved.lookback_hours + "시간으로 저장했습니다. 다음 실행부터 적용됩니다.", "ok");
        } catch (error) {
          if (!ctx.authLost(error)) setStatus(status, describe(error), "bad");
        }
      }).then(() => { saveLookback.disabled = Number(lookback.value) === config.lookback_hours; });
    } }, h("label", { for: "lookback" }, "조회 범위"), h("div", { class: "input-row" }, lookback, saveLookback));

    scheduleBody.replaceWith(h("div", { class: "stack" },
      h("div", { class: "row-between" },
        h("div", {}, h("strong", {}, "15분 간격 예약 수집"), h("p", { class: "muted small" }, "꺼져 있으면 예약과 수동 수집 모두 실행되지 않습니다.")),
        toggle),
      form,
      h("div", { class: "kv" },
        h("span", {}, "마지막 실제 Play 수집 성공"),
        h("strong", {}, health.last_play_success_at ? formatTime(health.last_play_success_at, { full: true }) + " KST" : "기록 없음"),
        badge(fresh.label, fresh.tone)),
      status,
    ));
  } catch (error) {
    if (ctx.authLost(error)) return;
    scheduleBody.replaceWith(emptyState("수집 설정을 불러오지 못했습니다", describe(error)));
  }

  // Manual run
  const progress = h("div", { class: "run-progress" });
  const runStatus = h("p", { class: "inline-status", role: "status" });
  const start = h("button", { type: "button", class: "btn btn-primary", disabled: !mocked }, "지금 수집");

  const poll = async (id) => {
    if (disposed) return;
    try {
      const run = await api.getRun(id);
      progress.replaceChildren(stepper(run), h("p", { class: "small muted" }, "요청 " + formatTime(run.requested_at) + " · 소요 " + duration(run)));
      if (run.state === "succeeded") {
        setStatus(runStatus, run.issue_count === 0 ? "수집에 성공했습니다. 이 구간에서 보고된 크래시는 0건입니다." : "수집에 성공했습니다. " + run.issue_count + "건을 갱신했습니다. " + formatWindow(run.window_start, run.window_end), "ok");
      } else if (run.state === "failed") {
        setStatus(runStatus, "수집 실패: " + describe(run.error), "bad");
      } else {
        timer = setTimeout(() => poll(id), POLL_MS);
        return;
      }
      start.disabled = false;
      loadHistory();
    } catch (error) {
      if (ctx.authLost(error)) return;
      setStatus(runStatus, "진행 상태를 확인하지 못했습니다. " + describe(error), "bad");
      start.disabled = false;
    }
  };

  start.addEventListener("click", async () => {
    if (start.disabled) return;
    start.disabled = true;
    setStatus(runStatus, "수집을 요청하는 중…");
    try {
      const run = await api.requestRun();
      setStatus(runStatus, "수집이 접수되었습니다. 수집기가 다음 실행 때 처리합니다.", "info");
      loadHistory();
      poll(run.id);
    } catch (error) {
      start.disabled = false;
      if (!ctx.authLost(error)) setStatus(runStatus, describe(error), "bad");
    }
  });

  nowBody.replaceWith(h("div", { class: "stack" },
    h("p", { class: "muted" }, mocked
      ? "설정된 조회 범위로 수집 요청을 접수합니다. 수집기는 다음 실행 때(최대 15분 간격) 대기 요청을 하나씩 처리합니다."
      : "현재는 OCI 워커의 예약 수집이 실행됩니다."),
    h("div", {}, start),
    progress,
    runStatus,
  ));

  await loadHistory();
  return () => { disposed = true; clearTimeout(timer); };
}
