import { api, sourceOf } from "../api.js";
import { describe } from "../messages.js";
import { useAction, useLoad } from "../requests.js";
import { Empty, Loading, MockTag, Status, formatTime, relative } from "../ui.jsx";
import { Row, Section } from "../settings/section.jsx";
import Agents from "../settings/agents.jsx";
import Integrations from "../settings/integrations.jsx";
import Policy from "../settings/policy.jsx";

function Play({ authLost }) {
  const { data, error } = useLoad(api.play, authLost);
  const check = useAction(authLost);
  const mock = sourceOf() === "mock";
  if (error) return <Empty title="Play 연결 상태를 불러오지 못했습니다">{describe(error)}</Empty>;
  if (!data) return <Loading />;
  return <>
    <Section title="Play 크래시 수집" description="수집 워커의 서비스 계정으로 Play Developer Reporting API를 조회합니다.">
      <div className="kv-list">
        <Row label="앱 패키지"><span className="mono">{data.package_name}</span></Row>
        <Row label="서비스 계정 자격 증명">서버에서 관리</Row>
        <Row label="마지막 실제 수집 성공">{data.last_play_success_at
          ? formatTime(data.last_play_success_at, { full: true }) + " KST (" + relative(data.last_play_success_at) + ")"
          : "아직 수집 성공 기록 없음"}</Row>
      </div>
      {mock && <>
        <div className="actions"><button type="button" className="btn btn-primary" disabled={Boolean(check.busy)} aria-busy={Boolean(check.busy)}
          onClick={() => check.run("check", "Play Developer Reporting API에 한 페이지 조회 중…", async report => {
            const result = await api.playCheck();
            report(result.package_name + " 조회 권한이 확인되었습니다. 조회 결과가 0건이어도 권한은 정상입니다.", "ok");
          })}>조회 권한 확인</button><MockTag /></div>
        <Status value={check.status} />
      </>}
    </Section>
    <div className="notice subtle">서비스 계정 JSON의 웹 등록·교체 방식은 아직 정하지 않았습니다. 권한이 거부되면 Play Console 관리자가 서비스 계정에 별무리 앱 읽기 권한을 부여했는지 확인하세요.{" "}
      <a href="https://play.google.com/console/" target="_blank" rel="noopener">Play Console 열기</a>
    </div>
  </>;
}

const TABS = {
  play: ["Play 수집", Play],
  agents: ["분석 에이전트", Agents],
  policy: ["이슈 정책", Policy],
  integrations: ["GitHub · Discord", Integrations],
};

export default function Settings({ params: [requested], authLost, refresh, title, subtitle }) {
  const tab = Object.hasOwn(TABS, requested) ? requested : "play";
  const [, View] = TABS[tab];
  return <div className="min-w-0">
    <div className="settings-tabs sticky z-30 mb-6 pb-3 pt-2"><nav className="settings-nav flex w-fit max-w-full gap-1 overflow-x-auto rounded-full p-1" aria-label="설정 항목">
      {Object.entries(TABS).map(([key, [label]]) =>
        <a key={key} href={"#/settings/" + key} className="settings-link rounded-full px-3 py-1 text-sm font-medium"
          aria-current={key === tab ? "page" : undefined}>{label}</a>)}
    </nav></div>
    <header className="page-head mb-8">
      <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
      <p className="muted mt-2 text-sm">{subtitle}</p>
    </header>
    <div className="settings-body"><View key={tab} authLost={authLost} refresh={refresh} /></div>
  </div>;
}
