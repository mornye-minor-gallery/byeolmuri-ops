import { api, sourceOf } from "../api.js";
import { h, icon, sourceTag, timeEl, formatTime, formatWindow, number, emptyState } from "../ui.js";
import { describe } from "../messages.js";

const ISSUES_URL = "https://github.com/mornye-minor-gallery/PetAI/issues/";
const state = { query: "", type: "all", github: "all", sort: "reports" };

const SORTS = {
  reports: (a, b) => b.issue.report_count - a.issue.report_count,
  users: (a, b) => b.issue.affected_users - a.issue.affected_users,
  recent: (a, b) => String(b.issue.last_report_at || "").localeCompare(String(a.issue.last_report_at || "")),
};

function title(issue) {
  return issue.cause || issue.error_type;
}

function shortId(playId) {
  return playId.split("/").pop();
}

function githubCell(item) {
  if (item.github_issue_number) {
    return h("a", { class: "gh-link", href: ISSUES_URL + item.github_issue_number, target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation() }, "#" + item.github_issue_number);
  }
  const publicationLabels = { held: "등록 보류", creating: "등록 중", uncertain: "등록 확인 중", retry: "등록 재시도" };
  const publication = publicationLabels[item.publication?.state];
  if (publication) return h("span", { class: "muted" }, publication);
  const labels = { review: "연결 후보", draft: "초안 있음", retry: "재시도 대기" };
  return h("span", { class: "muted" }, labels[item.analysis?.state] || "미연결");
}

function renderAnalysis(analysis) {
  if (!analysis) return null;
  if (analysis.state === "review") {
    return h("section", { class: "sheet-analysis" },
      h("h3", {}, "기존 이슈 후보"),
      h("ul", {}, analysis.candidates.map((issueNumber) =>
        h("li", {}, h("a", { href: ISSUES_URL + issueNumber, target: "_blank", rel: "noopener" }, "#" + issueNumber)))),
    );
  }
  if (analysis.state === "draft") {
    return h("section", { class: "sheet-analysis" },
      h("h3", {}, "이슈 초안"),
      h("strong", {}, analysis.draft.title),
      h("p", { class: "draft-copy" }, analysis.draft.body),
    );
  }
  if (analysis.state === "retry") {
    return h("section", { class: "sheet-analysis" },
      h("h3", {}, "분석 재시도 대기"),
      h("p", {}, describe(analysis.error)),
    );
  }
  return null;
}

function renderPublication(publication) {
  if (!publication) return null;
  const labels = {
    held: "등록 보류", retry: "등록 재시도 대기", creating: "GitHub 등록 중",
    uncertain: "GitHub 등록 확인 중", linked: "기존 GitHub 이슈 연결됨", published: "GitHub 자동 등록됨",
  };
  const notifications = {
    pending: "Discord 전송 대기", sending: "Discord 전송 중",
    uncertain: "Discord 전송 결과 미확인", sent: "Discord 알림 발송 완료",
  };
  return h("section", { class: "sheet-analysis" },
    h("h3", {}, "자동 등록"),
    h("strong", {}, labels[publication.state]),
    publication.reason && h("p", {}, describe(publication.reason)),
    publication.notification_state && h("p", {}, notifications[publication.notification_state]),
    publication.notification_error && h("p", {}, describe(publication.notification_error)),
  );
}

function windowSummary(items) {
  const windows = new Set(items.map((item) => item.window_start + "|" + item.window_end));
  if (windows.size === 0) return null;
  if (windows.size === 1) {
    const reports = items.reduce((sum, item) => sum + item.issue.report_count, 0);
    return h("p", { class: "window-note" }, "집계 구간 " + formatWindow(items[0].window_start, items[0].window_end) + " · 합계 " + number.format(reports) + "건");
  }
  return h("p", { class: "window-note warn" }, "집계 구간이 서로 다른 항목 " + windows.size + "종이 섞여 있어 합계를 표시하지 않습니다. 각 행의 구간을 확인하세요.");
}

function renderTable(items, onOpen) {
  if (!items.length) return emptyState("조건에 맞는 크래시가 없습니다", "검색어나 필터를 바꿔 보세요.");
  const rows = items.map((item) => {
    const { issue } = item;
    const row = h("tr", { tabindex: "0", onclick: () => onOpen(item), onkeydown: (e) => { if (e.key === "Enter") onOpen(item); } },
      h("td", { class: "col-title" },
        h("div", { class: "crash-title" },
          h("span", { class: "type-chip type-" + issue.error_type.toLowerCase() }, issue.error_type),
          h("strong", {}, title(issue)),
        ),
        h("div", { class: "crash-sub" }, issue.location || "위치 정보 없음"),
      ),
      h("td", { class: "num" }, number.format(issue.report_count)),
      h("td", { class: "num" }, number.format(issue.affected_users)),
      h("td", {}, issue.version_code ? "v" + issue.version_code : "—"),
      h("td", {}, timeEl(issue.last_report_at)),
      h("td", {}, githubCell(item)),
    );
    return row;
  });
  return h("div", { class: "table-wrap" },
    h("table", { class: "data-table crash-table" },
      h("thead", {}, h("tr", {},
        h("th", { scope: "col" }, "크래시"),
        h("th", { scope: "col", class: "num" }, "발생"),
        h("th", { scope: "col", class: "num" }, "영향 사용자"),
        h("th", { scope: "col" }, "앱 버전"),
        h("th", { scope: "col" }, "마지막 관측"),
        h("th", { scope: "col" }, "GitHub"),
      )),
      h("tbody", {}, rows),
    ),
  );
}

function renderDetail(item, close) {
  const { issue } = item;
  const playOrigin = sourceOf() === "mock" ? "https://example.invalid/" : "https://play.google.com/";
  const playUrl = issue.issue_url?.startsWith(playOrigin) ? issue.issue_url : null;
  const field = (label, value) => h("div", { class: "field" }, h("dt", {}, label), h("dd", {}, value));
  return h("aside", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": "sheet-title" },
    h("header", { class: "sheet-head" },
      h("div", {},
        h("span", { class: "type-chip type-" + issue.error_type.toLowerCase() }, issue.error_type),
        h("h2", { id: "sheet-title" }, title(issue)),
        h("p", { class: "mono" }, issue.location || "위치 정보 없음"),
      ),
      h("button", { type: "button", class: "icon-btn", "aria-label": "닫기", onclick: close }, icon("close", 18)),
    ),
    h("div", { class: "sheet-window" },
      h("span", {}, "집계 구간"),
      h("strong", {}, formatWindow(item.window_start, item.window_end)),
      h("small", {}, "아래 수치는 이 구간 기준이며 다른 구간의 수치와 합산하지 않습니다."),
    ),
    h("div", { class: "sheet-metrics" },
      h("div", {}, h("span", {}, "발생"), h("strong", {}, number.format(issue.report_count)), h("small", {}, "건")),
      h("div", {}, h("span", {}, "영향 사용자"), h("strong", {}, number.format(issue.affected_users)), h("small", {}, "명")),
    ),
    h("dl", { class: "fields" },
      field("마지막 관측", formatTime(issue.last_report_at, { full: true }) + " KST"),
      field("앱 버전", issue.version_code ? "versionCode " + issue.version_code : "—"),
      field("Play 이슈 ID", h("span", { class: "mono" }, shortId(issue.play_id))),
      field("GitHub 이슈", item.github_issue_number ? "#" + item.github_issue_number : "연결되지 않음"),
    ),
    renderAnalysis(item.analysis),
    renderPublication(item.publication),
    h("div", { class: "sheet-actions" },
      playUrl
        ? h("a", { class: "btn btn-primary", href: playUrl, target: "_blank", rel: "noopener" }, "Play Console에서 보기", icon("external", 14))
        : h("span", { class: "muted" }, "Play Console 링크 없음"),
      item.github_issue_number
        ? h("a", { class: "btn btn-ghost", href: ISSUES_URL + item.github_issue_number, target: "_blank", rel: "noopener" }, "PetAI 이슈 #" + item.github_issue_number, icon("external", 14))
        : null,
    ),
  );
}

export async function render(view, ctx, [first, observationId] = []) {
  const scope = first === "latest" || first === "latest-unlinked" ? first : null;
  const selected = scope ? observationId : first;
  const base = scope ? "#/crashes/" + scope : "#/crashes";
  const filters = scope ? { query: "", type: "CRASH", github: scope === "latest-unlinked" ? "unlinked" : "all", sort: "users" } : state;
  const scopeTitle = scope === "latest-unlinked" ? "최신 집계 · GitHub 미연결" : "최신 Play 집계";
  const toolbar = h("div", { class: "toolbar" });
  const summary = h("div");
  const list = h("div", { class: "loading-block" }, h("div", { class: "skeleton table-skel" }));
  view.replaceChildren(
    h("section", { class: "panel" },
      h("header", { class: "panel-head" }, h("h2", {}, scope ? scopeTitle : "Play 크래시"), sourceOf("incidents") === "mock" && sourceTag("mock")),
      toolbar, summary, list,
    ),
  );

  let items;
  let windowLabel;
  try {
    if (scope) {
      const { run, incidents } = await api.observations();
      if (incidents === null) {
        list.replaceWith(emptyState("최신 Play 집계를 기다리는 중입니다", "수집 화면에서 마지막 실행 상태를 확인하세요.",
          h("a", { class: "btn", href: "#/collection" }, "수집 화면으로")));
        return;
      }
      windowLabel = "집계 구간 " + formatWindow(run.window_start, run.window_end);
      items = incidents;
    } else {
      items = await api.incidents();
    }
  } catch (error) {
    if (ctx.authLost(error)) return;
    list.replaceWith(emptyState("크래시 목록을 불러오지 못했습니다", describe(error),
      h("button", { type: "button", class: "btn btn-ghost", onclick: () => ctx.refresh() }, "다시 시도")));
    return;
  }
  if (!items.length) {
    list.replaceWith(emptyState("수집된 크래시가 없습니다", "최근 수집 구간에서 Play가 보고한 크래시가 없거나 아직 수집하지 않았습니다. 수집 화면에서 상태를 확인하세요.",
      h("a", { class: "btn btn-ghost", href: "#/collection" }, "수집 화면으로")));
    return;
  }

  const open = (item) => ctx.navigate(base + "/" + encodeURIComponent(item.issue.play_id));
  let current = list;
  const draw = () => {
    const query = filters.query.trim().toLowerCase();
    const filtered = items.filter(({ issue, github_issue_number }) =>
      (filters.type === "all" || issue.error_type === filters.type)
      && (filters.github === "all" || (filters.github === "linked") === Boolean(github_issue_number))
      && (!query || [issue.cause, issue.location, issue.play_id].some((value) => value && value.toLowerCase().includes(query))),
    ).sort(SORTS[filters.sort]);
    summary.replaceChildren(windowSummary(filtered) || (windowLabel && h("p", { class: "window-note" }, windowLabel)) || "");
    const next = renderTable(filtered, open);
    current.replaceWith(next);
    current = next;
  };

  const types = [...new Set(items.map((item) => item.issue.error_type))];
  const select = (label, key, options) => h("label", { class: "select" }, h("span", { class: "sr-only" }, label),
    h("select", { onchange: (e) => { filters[key] = e.target.value; draw(); } },
      options.map(([value, text]) => h("option", { value, selected: filters[key] === value }, text))));
  toolbar.append(
    h("input", { type: "search", class: "search", placeholder: "원인, 위치, ID 검색", value: filters.query, "aria-label": "크래시 검색",
      oninput: (e) => { filters.query = e.target.value; draw(); } }),
    !scope && select("유형", "type", [["all", "모든 유형"], ...types.map((type) => [type, type])]),
    scope !== "latest-unlinked" && select("GitHub 연결", "github", [["all", "GitHub 전체"], ["linked", "이슈 연결됨"], ["unlinked", "미연결"]]),
    select("정렬", "sort", [["reports", "발생 많은 순"], ["users", "영향 사용자 순"], ["recent", "최근 관측 순"]]),
  );
  draw();

  if (selected) {
    let playId;
    try { playId = decodeURIComponent(selected); } catch { return; }
    const item = items.find((entry) => entry.issue.play_id === playId
      && (scope !== "latest-unlinked" || !entry.github_issue_number));
    if (!item) {
      if (scope) view.prepend(h("p", { class: "notice subtle" }, "선택한 크래시는 현재 집계에 없습니다.",
        " ", h("a", { href: "#/crashes/" + encodeURIComponent(playId) }, "저장된 장애 상세 보기")));
      return;
    }
    const close = () => ctx.navigate(base);
    const scrim = h("div", { class: "scrim", onclick: close });
    const sheet = renderDetail(item, close);
    const onKey = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    view.append(scrim, sheet);
    sheet.querySelector(".icon-btn").focus();
    return () => document.removeEventListener("keydown", onKey);
  }
}
