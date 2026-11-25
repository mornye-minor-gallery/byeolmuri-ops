import { mockScenario } from "./api.js";
import { describe } from "./messages.js";

function GoogleMark() {
  const paths = [
    ["#FFC107", "M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"],
    ["#FF3D00", "M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"],
    ["#4CAF50", "M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"],
    ["#1976D2", "M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"],
  ];
  return <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
    {paths.map(([fill, d]) => <path key={fill} fill={fill} d={d} />)}
  </svg>;
}

export default function Login({ kind, detail, retry, brand, themeButton }) {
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
  return <main className="login">
    <div className="w-full max-w-sm">
      <div className="mb-10 text-center">{brand}</div>
      <div className="login-card">
        <div className={"login-state tone-" + tone}><h1>{title}</h1><p>{body}</p></div>
        <div className="login-actions">
          {canSignIn && <a className="btn btn-primary btn-lg" href={mockScenario ? "?mock=healthy" : "./auth/login"}>
            <GoogleMark />{kind === "denied" ? "다른 Google 계정으로 로그인" : "Google로 로그인"}
          </a>}
          {canRetry && <button type="button" className="btn btn-ghost btn-lg" onClick={retry}>다시 확인</button>}
        </div>
      </div>
      <p className="login-foot">운영자 로그인과 Play 수집 권한은 별도로 관리됩니다.</p>
    </div>
    <div className="login-theme">{themeButton}</div>
  </main>;
}
