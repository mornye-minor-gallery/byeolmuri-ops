import { api, mockScenario, markSession, hadSession, clearSnapshot } from "./api.js";
import { SCENARIOS } from "./mock.js";
import { describe } from "./messages.js";
import { h, icon } from "./ui.js";
import * as overview from "./views/overview.js";
import * as crashes from "./views/crashes.js";
import * as collection from "./views/collection.js";
import * as settings from "./views/settings.js";

const ROUTES = {
  overview: { title: "운영 대시보드", label: "대시보드", subtitle: "크래시 관측, 수집 상태, 팀 운영 자료", icon: "overview", view: overview },
  crashes: { title: "크래시 · 이슈", label: "크래시", subtitle: "Play 관측과 GitHub 이슈 연결", icon: "crash", view: crashes },
  collection: { title: "수집", subtitle: "예약 수집과 최근 실행 기록", icon: "collect", view: collection },
  settings: { title: "설정", subtitle: "수집 연결, 분석 모델, 자동 등록 정책과 알림", icon: "settings", view: settings },
};
const EXTERNAL = [
  ["Google Play Console", "https://play.google.com/console/"],
  ["PetAI 이슈", "https://github.com/mornye-minor-gallery/PetAI/issues"],
];

const root = document.getElementById("app");
let operator = null;
let cleanup = null;
let renderToken = 0;
let viewNode;
let titleNode;
let subtitleNode;

function brand() {
  return h("a", { class: "brand", href: "#/overview" },
    h("span", { class: "brand-mark", "aria-hidden": "true" }, h("span"), h("span"), h("span")),
    h("span", { class: "brand-name" }, "별무리", h("em", {}, "ops")));
}

const THEME_KEY = "byeolmuri-ops.theme";
function currentTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === "light" ? "#ffffff" : "#1d1d20";
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* ignore */ }
  for (const btn of document.querySelectorAll("[data-theme-toggle]")) updateThemeButton(btn, theme);
}
function updateThemeButton(btn, theme = currentTheme()) {
  const isLight = theme === "light";
  const nextLabel = isLight ? "다크 모드로 전환" : "라이트 모드로 전환";
  btn.setAttribute("aria-label", nextLabel);
  btn.setAttribute("title", nextLabel);
  btn.replaceChildren(icon(isLight ? "moon" : "sun", 16), h("span", { class: "theme-btn-text" }, isLight ? "다크" : "라이트"));
}
function themeButton(extraClass = "") {
  const btn = h("button", {
    type: "button",
    class: ("btn btn-ghost btn-sm theme-toggle " + extraClass).trim(),
    dataset: { themeToggle: "1" },
    onclick: () => applyTheme(currentTheme() === "light" ? "dark" : "light"),
  });
  updateThemeButton(btn);
  return btn;
}

function mockBar() {
  if (!mockScenario) return null;
  const select = h("select", { "aria-label": "모의 시나리오", onchange: (e) => {
    const url = new URL(location.href);
    url.searchParams.set("mock", e.target.value);
    location.href = url.toString();
  } }, Object.entries(SCENARIOS).map(([key, label]) => h("option", { value: key, selected: key === mockScenario }, label)));
  return h("div", { class: "mock-bar", role: "note" },
    h("strong", {}, "모의 미리보기"), h("span", {}, "모든 응답이 합성 데이터입니다. 운영 서버를 호출하지 않습니다."), select);
}

// ---------- Login ----------
function loginScreen(kind, detail) {
  const copy = {
    signedOut: ["운영자 로그인", "팀 인증을 통과한 계정은 Google로 로그인해 운영할 수 있습니다.", true, false],
    expired: ["세션이 만료되었습니다", "보안을 위해 8시간이 지나면 다시 로그인해야 합니다. 작업 중이던 화면으로 돌아옵니다.", true, false],
    loggedOut: ["로그아웃했습니다", "다시 사용하려면 로그인하세요.", true, false],
    denied: ["Google 계정을 확인할 수 없습니다", describe("google_identity_unverified") + " 이메일을 인증하거나 다른 Google 계정으로 로그인하세요.", true, false],
    unconfigured: ["서버 설정이 완료되지 않았습니다", describe("google_login_unconfigured") + " 서버에 Google OAuth 클라이언트를 설정한 뒤 다시 확인하세요.", false, true],
    unreachable: ["운영 서버에 연결할 수 없습니다", detail || describe("network_unreachable"), false, true],
  }[kind];
  const [title, body, canSignIn, canRetry] = copy;
  const tone = kind === "denied" || kind === "unreachable" ? "bad" : kind === "unconfigured" || kind === "expired" ? "warn" : "idle";
  root.replaceChildren(
    mockBar() || "",
    h("main", { class: "login" },
      h("div", { class: "login-card" },
        h("div", { class: "row-between" }, brand(), themeButton()),
        h("div", { class: "login-state tone-" + tone },
          h("h1", {}, title),
          h("p", {}, body)),
        h("div", { class: "login-actions" },
          canSignIn && h("a", { class: "btn btn-primary btn-lg", href: mockScenario ? "?mock=healthy" : "./auth/login" }, googleMark(), kind === "denied" ? "다른 Google 계정으로 로그인" : "Google로 로그인"),
          canRetry && h("button", { type: "button", class: "btn btn-ghost btn-lg", onclick: boot }, "다시 확인")),
        h("p", { class: "login-foot" }, "운영자 로그인과 Play 수집 권한은 별도로 관리됩니다."),
      )),
  );
}

function googleMark() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 48 48");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("aria-hidden", "true");
  const paths = [
    ["#FFC107", "M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"],
    ["#FF3D00", "M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"],
    ["#4CAF50", "M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"],
    ["#1976D2", "M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"],
  ];
  for (const [fill, d] of paths) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", fill);
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

// Returns true when the error ended the session and the login screen took over.
function authLost(error) {
  if (error?.status !== 401) return false;
  operator = null;
  clearSnapshot();
  teardown();
  loginScreen("expired");
  return true;
}

// ---------- Shell ----------
function navLinks() {
  return Object.entries(ROUTES).map(([key, route]) =>
    h("a", { class: "primary-link", href: "#/" + key, dataset: { route: key } },
      icon(route.icon, 15), h("span", {}, route.label || route.title)));
}

async function logout(button) {
  button.disabled = true;
  try {
    await api.logout();
    operator = null;
    markSession(false);
    clearSnapshot();
    teardown();
    loginScreen("loggedOut");
  } catch (error) {
    if (authLost(error)) return;
    button.disabled = false;
    alert("로그아웃을 확인하지 못했습니다. " + describe(error));
  }
}

function accountMenu() {
  const logoutBtn = h("button", { type: "button", class: "account-action" }, "로그아웃");
  logoutBtn.addEventListener("click", () => logout(logoutBtn));
  const menu = h("details", { class: "account-menu" },
    h("summary", { class: "avatar", "aria-label": "운영자 메뉴", title: "운영자 메뉴" },
      (operator.email || "?").slice(0, 1).toUpperCase()),
    h("div", { class: "account-panel" },
      h("div", { class: "account-owner" }, h("small", {}, "운영자"), h("strong", {}, operator.email)),
      EXTERNAL.map(([label, href]) => h("a", { class: "account-action", href, target: "_blank", rel: "noopener" },
        label, icon("external", 14))),
      logoutBtn));
  menu.addEventListener("focusout", (event) => {
    if (!menu.contains(event.relatedTarget)) menu.open = false;
  });
  menu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !menu.open) return;
    menu.open = false;
    menu.querySelector("summary").focus();
  });
  return menu;
}

function shell() {
  titleNode = h("h1");
  subtitleNode = h("p", { class: "muted" });
  viewNode = h("div", { class: "view", id: "view", tabindex: "-1" });

  root.replaceChildren(
    h("header", { class: "masthead" },
      mockBar() || "",
      h("div", { class: "masthead-inner" },
        brand(),
        h("nav", { class: "primary-nav", "aria-label": "주 메뉴" }, navLinks()),
        h("div", { class: "masthead-actions" }, themeButton(), accountMenu()))),
    h("main", { class: "main" },
      h("header", { class: "page-head" }, titleNode, subtitleNode),
      viewNode),
  );
}

function teardown() {
  renderToken += 1;
  if (typeof cleanup === "function") cleanup();
  cleanup = null;
}

async function route() {
  if (!operator) return;
  const [key = "overview", ...rest] = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const name = Object.hasOwn(ROUTES, key) ? key : "overview";
  const target = ROUTES[name];
  const sameScreen = viewNode.dataset.route === name;
  teardown();
  const token = renderToken;

  document.title = target.title + " · 별무리 옵스";
  titleNode.textContent = target.title;
  subtitleNode.textContent = target.subtitle;
  viewNode.dataset.route = name;
  for (const link of document.querySelectorAll("[data-route]")) {
    const active = link.dataset.route === name;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }

  const ctx = {
    navigate: (hash) => { location.hash = hash; },
    refresh: () => route(),
    authLost,
  };
  const result = await target.view.render(viewNode, ctx, rest);
  if (token !== renderToken) {
    if (typeof result === "function") result();
    return;
  }
  cleanup = result;
  if (!sameScreen) viewNode.focus({ preventScroll: true });
}

async function boot() {
  root.replaceChildren(mockBar() || "", h("div", { class: "boot" }, brand(), h("p", { class: "muted" }, "운영자 세션 확인 중…")));
  const authError = new URLSearchParams(location.search).get("auth_error");
  if (authError === "google_identity_unverified") return loginScreen("denied");
  try {
    operator = await api.session();
  } catch (error) {
    operator = null;
    if (error.status === 401) {
      clearSnapshot();
      return loginScreen(hadSession() ? "expired" : "signedOut");
    }
    if (error.status === 403 && error.code === "google_identity_unverified") return loginScreen("denied");
    if (error.code === "google_login_unconfigured" || error.status === 404) return loginScreen("unconfigured");
    return loginScreen("unreachable", describe(error));
  }
  markSession(true);
  shell();
  if (!location.hash) history.replaceState(null, "", "#/overview");
  route();
}

window.addEventListener("hashchange", route);
boot();
