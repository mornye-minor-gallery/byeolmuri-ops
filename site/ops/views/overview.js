import { api, saveSnapshot, loadSnapshot } from "../api.js";
import { describe } from "../messages.js";
import { h, emptyState, formatTime, formatWindow, relative } from "../ui.js";

const STALE_SECONDS = 3600;

export const RUN_STATES = {
  queued: ["접수됨", "info"],
  running: ["실행 중", "info"],
  succeeded: ["성공", "ok"],
  failed: ["실패", "bad"],
};

export function playFreshness(health) {
  const last = health.last_play_success_at;
  if (last === null || last === undefined) return { tone: "warn", label: "수집 기록 없음" };
  const age = Date.now() / 1000 - last;
  if (age >= STALE_SECONDS) return { tone: health.collection_enabled ? "bad" : "warn", label: "오래됨" };
  return { tone: "ok", label: "최신" };
}

export function render(view, ctx) {
  const host = h("div", {}, h("div", { class: "skeleton grid-skel", role: "status", "aria-label": "대시보드 로딩 중" }));
  view.replaceChildren(host);
  let disposed = false;
  let unmount;
  import("../dashboard/dashboard.js").then(({ mountDashboard }) => {
    if (disposed) return;
    unmount = mountDashboard(host, {
      async loadOps() {
        const [health, observations] = await Promise.all([api.health(), api.observations()]);
        const data = { health, observations };
        if (!disposed) saveSnapshot(data);
        return data;
      },
      loadBuild: api.latestBuild,
      cached: loadSnapshot,
      authLost: ctx.authLost,
      describe,
      date: formatTime,
      relative,
      window: formatWindow,
    });
  }).catch(() => {
    if (!disposed) host.replaceChildren(emptyState(
      "대시보드를 불러오지 못했습니다", "다시 시도하거나 수집 화면에서 상태를 확인하세요.",
      h("button", { type: "button", class: "btn", onclick: ctx.refresh }, "다시 시도")));
  });
  return () => {
    disposed = true;
    unmount?.();
  };
}
