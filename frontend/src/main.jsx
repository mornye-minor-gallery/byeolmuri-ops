import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, clearSnapshot, hadSession, markSession, mockScenario } from "./api.js";
import { describe } from "./messages.js";
import { SCENARIOS } from "./mock.js";
import { Icon } from "./ui.jsx";
import Login from "./login.jsx";
import Overview from "./pages/overview.jsx";
import Crashes from "./pages/crashes.jsx";
import Collection from "./pages/collection.jsx";
import Settings from "./pages/settings.jsx";

const ROUTES = {
  overview: { title: "운영 대시보드", label: "대시보드", subtitle: "크래시 관측, 수집 상태, 팀 운영 자료", icon: "overview", View: Overview },
  crashes: { title: "크래시 · 이슈", label: "크래시", subtitle: "Play 관측과 GitHub 이슈 연결", icon: "crash", View: Crashes },
  collection: { title: "수집", label: "수집", subtitle: "예약 수집과 최근 실행 기록", icon: "collect", View: Collection },
  settings: { title: "설정", label: "설정", subtitle: "수집 연결, 분석 모델, 자동 등록 정책과 알림", icon: "settings", View: Settings },
};
const EXTERNAL = [
  ["Google Play Console", "https://play.google.com/console/"],
  ["PetAI 이슈", "https://github.com/mornye-minor-gallery/PetAI/issues"],
];

function Brand({ login = false }) {
  return <a className={login ? "brand login-brand flex-col gap-3" : "brand"} href="#/overview">
    <span className={"brand-mark grid shrink-0 place-items-center " + (login ? "size-16" : "size-9")} aria-hidden="true"><span /><span /><span /></span>
    <span className={login ? "text-4xl font-extrabold tracking-tight" : "brand-name"}>{login ? "별무리 옵스" : <>별무리 <em>ops</em></>}</span>
  </a>;
}

function ThemeButton({ theme, toggle }) {
  const light = theme === "light";
  const label = light ? "다크 모드로 전환" : "라이트 모드로 전환";
  return <button type="button" className="btn btn-ghost btn-sm theme-toggle" aria-label={label} title={label} onClick={toggle}>
    <Icon name={light ? "moon" : "sun"} size={16} />
    <span className="theme-btn-text">{light ? "다크" : "라이트"}</span>
  </button>;
}

function MockBar() {
  if (!mockScenario) return null;
  return <div className="mock-bar" role="note">
    <strong>모의 미리보기</strong><span>모든 응답이 합성 데이터입니다. 운영 서버를 호출하지 않습니다.</span>
    <select aria-label="모의 시나리오" value={mockScenario} onChange={event => {
      const url = new URL(location.href);
      url.searchParams.set("mock", event.target.value);
      location.href = url.toString();
    }}>
      {Object.entries(SCENARIOS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  </div>;
}

function AccountMenu({ operator, onLogout }) {
  const [busy, setBusy] = useState(false);
  const summary = useRef(null);
  return <details className="account-menu" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={event => {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.currentTarget.open = false;
    summary.current?.focus();
  }}>
    <summary ref={summary} className="avatar" aria-label="운영자 메뉴" title="운영자 메뉴">{(operator.email || "?")[0].toUpperCase()}</summary>
    <div className="account-panel">
      <div className="account-owner"><small>운영자</small><strong>{operator.email}</strong></div>
      {EXTERNAL.map(([label, href]) => <a key={href} className="account-action" href={href} target="_blank" rel="noopener">{label}<Icon name="external" size={14} /></a>)}
      <button type="button" className="account-action" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await onLogout(); } finally { setBusy(false); }
      }}>로그아웃</button>
    </div>
  </details>;
}

function Links({ active, mobile, close }) {
  return Object.entries(ROUTES).map(([key, route]) =>
    <a key={key} className={"primary-link flex items-center px-4 text-sm font-medium " + (mobile
         ? "w-full gap-2 rounded-xl py-2.5" : "gap-1.5 rounded-[9999px] py-1.5")}
       href={"#/" + key} aria-current={active === key ? "page" : undefined} onClick={close}>
      <Icon name={route.icon} size={16} /><span>{route.label}</span>
    </a>);
}

function Shell({ operator, themeButton, onLogout, authLost }) {
  const [hash, setHash] = useState(location.hash);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const masthead = useRef(null);
  const main = useRef(null);
  const view = useRef(null);
  const menuButton = useRef(null);
  const lastPage = useRef(null);
  const [key, ...params] = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const active = Object.hasOwn(ROUTES, key) ? key : "overview";
  const { View, title, subtitle } = ROUTES[active];

  useEffect(() => {
    function route() { setHash(location.hash); setMobileOpen(false); }
    window.addEventListener("hashchange", route);
    return () => window.removeEventListener("hashchange", route);
  }, []);

  useEffect(() => {
    const header = masthead.current;
    const body = main.current;
    const sync = () => body.style.setProperty("--masthead-height", header.offsetHeight + "px");
    const observer = new ResizeObserver(sync);
    sync();
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    document.title = title + " · 별무리 옵스";
    if (lastPage.current !== active) view.current?.focus({ preventScroll: true });
    lastPage.current = active;
  }, [active, title]);

  return <>
    <header ref={masthead} className="masthead sticky top-0 z-50">
      <MockBar />
      <div className="px-6 py-5 md:px-12">
        <div className="masthead-inner relative mx-auto flex max-w-7xl items-center">
          <Brand />
          <nav className="primary-nav absolute left-1/2 hidden -translate-x-1/2 items-center gap-1 rounded-[9999px] p-1 lg:flex" aria-label="주 메뉴">
            <Links active={active} />
          </nav>
          <div className="masthead-actions ml-auto flex items-center gap-2">
            {themeButton}<AccountMenu operator={operator} onLogout={onLogout} />
            <div className="flex lg:hidden"><button ref={menuButton} type="button" className="mobile-menu-button btn btn-ghost" aria-label={mobileOpen ? "주 메뉴 닫기" : "주 메뉴 열기"}
              aria-controls="mobile-navigation" aria-expanded={mobileOpen} onClick={() => setMobileOpen(open => !open)}>
              <Icon name={mobileOpen ? "close" : "menu"} size={20} />
            </button></div>
          </div>
        </div>
      </div>
      <nav id="mobile-navigation" className="mobile-navigation px-4 pt-3 pb-2 lg:hidden" aria-label="모바일 메뉴" hidden={!mobileOpen}
        onKeyDown={event => {
          if (event.key !== "Escape") return;
          setMobileOpen(false);
          menuButton.current?.focus();
        }}>
        <div className="mx-auto grid max-w-7xl gap-1"><Links active={active} mobile close={() => setMobileOpen(false)} /></div>
      </nav>
    </header>
    <main ref={main} className="main mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-10">
      {(active === "crashes" || active === "collection") && <header className="page-head mb-8">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        <p className="muted mt-2 text-sm">{subtitle}</p>
      </header>}
      <div className="view grid gap-6" id="view" tabIndex={-1} ref={view}>
        <View key={active + ":" + revision} params={params} title={title} subtitle={subtitle} authLost={authLost} refresh={() => setRevision(value => value + 1)} />
      </div>
    </main>
  </>;
}

function App() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme === "light" ? "light" : "dark");
  const [session, setSession] = useState({ kind: "loading" });
  const attempt = useRef(0);

  function toggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    document.querySelector('meta[name="theme-color"]').content = next === "light" ? "#ffffff" : "#1d1d20";
    try { localStorage.setItem("byeolmuri-ops.theme", next); } catch { /* Browser storage may be disabled. */ }
    setTheme(next);
  }

  const authLost = useCallback((error) => {
    if (error?.status !== 401) return false;
    clearSnapshot();
    setSession({ kind: "expired" });
    return true;
  }, []);

  const boot = useCallback(async () => {
    const request = ++attempt.current;
    setSession({ kind: "loading" });
    if (new URLSearchParams(location.search).get("auth_error") === "google_identity_unverified") {
      setSession({ kind: "denied" });
      return;
    }
    try {
      const operator = await api.session();
      if (request !== attempt.current) return;
      markSession(true);
      if (!location.hash) history.replaceState(null, "", "#/overview");
      setSession({ kind: "ready", operator });
    } catch (error) {
      if (request !== attempt.current) return;
      if (error.status === 401) {
        clearSnapshot();
        setSession({ kind: hadSession() ? "expired" : "signedOut" });
      } else if (error.status === 403 && error.code === "google_identity_unverified") {
        setSession({ kind: "denied" });
      } else if (error.code === "google_login_unconfigured" || error.status === 404) {
        setSession({ kind: "unconfigured" });
      } else {
        setSession({ kind: "unreachable", detail: describe(error) });
      }
    }
  }, []);

  useEffect(() => { void boot(); }, [boot]);
  useEffect(() => { if (session.kind !== "ready") document.title = "별무리 옵스"; }, [session.kind]);

  async function logout() {
    try {
      await api.logout();
      markSession(false);
      clearSnapshot();
      setSession({ kind: "loggedOut" });
    } catch (error) {
      if (!authLost(error)) alert("로그아웃을 확인하지 못했습니다. " + describe(error));
    }
  }

  const themeButton = <ThemeButton theme={theme} toggle={toggleTheme} />;
  if (session.kind === "ready") return <Shell operator={session.operator} themeButton={themeButton} onLogout={logout} authLost={authLost} />;
  return <><MockBar />{session.kind === "loading"
    ? <div className="boot"><Brand /><p className="muted">운영자 세션 확인 중…</p></div>
    : <Login kind={session.kind} detail={session.detail} retry={boot} brand={<Brand login />} themeButton={themeButton} />}</>;
}

createRoot(document.getElementById("app")).render(<App />);
