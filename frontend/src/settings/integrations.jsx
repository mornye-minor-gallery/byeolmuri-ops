import { useState } from "react";
import { api, sourceOf } from "../api.js";
import { describe } from "../messages.js";
import { useAction, useLoad } from "../requests.js";
import { Badge, Empty, Icon, Loading, MockTag, Status, formatTime } from "../ui.jsx";
import { Row, Section } from "./section.jsx";

const mocked = sourceOf() === "mock";
function Github({ data, authLost }) {
  const action = useAction(authLost);
  const configured = data.state === "configured";
  return <Section title="GitHub App" description="PetAI 저장소에 설치된 GitHub App이 이슈를 쓸 수 있는지 확인합니다.">
    <div className="kv-list"><Row label="저장소"><span className="mono">{data.repository}</span></Row>
      <Row label="App 자격 증명"><Badge tone={configured ? "ok" : "warn"}>{configured ? "서버에 설정됨" : "미설정"}</Badge></Row></div>
    <div className="actions">
      <button type="button" className="btn btn-primary" disabled={!configured || Boolean(action.busy)} aria-busy={Boolean(action.busy)}
        onClick={() => action.run("check", "설치 토큰을 발급해 권한을 확인하는 중…", async report => {
          const checked = await api.githubCheck();
          report(checked.repository + " · 이슈 쓰기 권한이 확인되었습니다.", "ok");
        })}>이슈 쓰기 권한 확인</button>
      <a className="btn btn-ghost" href="https://github.com/organizations/mornye-minor-gallery/settings/apps" target="_blank" rel="noopener">
        조직의 GitHub Apps<Icon name="external" size={14} />
      </a>
      {mocked && <MockTag />}
    </div>
    <Status value={!configured ? { text: describe("github_app_unconfigured"), tone: "warn" } : action.status} />
  </Section>;
}

const DISCORD_STATES = { registered: ["등록됨", "ok"], empty: ["미등록", "warn"], unconfigured: ["서버 설정 필요", "warn"], unavailable: ["읽기 실패", "bad"] };

function Discord({ initial, authLost }) {
  const [data, setData] = useState(initial);
  const action = useAction(authLost);
  const registered = data.state === "registered";
  const [label, tone] = DISCORD_STATES[data.state] || [data.state, "idle"];
  const defaultStatus = {
    unconfigured: { text: describe("discord_storage_unconfigured"), tone: "warn" },
    unavailable: { text: describe(data.error) + " 새 URL로 다시 등록할 수 있습니다.", tone: "bad" },
    empty: { text: "알림을 받을 텍스트 채널에서 웹훅 URL을 복사해 등록하세요." },
  }[data.state];

  return <Section title="Discord 알림" description="장애 알림을 받을 Discord 텍스트 채널의 수신 웹훅입니다.">
    <div className="kv-list"><Row label="상태"><Badge tone={tone}>{label}</Badge></Row>
      {registered && <Row label="웹훅 이름">{data.name}</Row>}
      {registered && data.updated_at && <Row label="마지막 교체">{formatTime(data.updated_at, { full: true })} KST</Row>}
    </div>
    {data.state !== "unconfigured" && <form className="stack-sm" onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      const value = new FormData(form).get("webhook");
      form.reset();
      void action.run("save", "Discord에서 웹훅을 확인하는 중…", async report => {
        const saved = await api.discordSave(value);
        setData({ ...saved, updated_at: Date.now() / 1000 });
        report(saved.name + " 웹훅을 저장했습니다. 테스트 메시지로 수신을 확인하세요.", "ok");
      });
    }}>
      <label htmlFor="webhook-url">수신 웹훅 URL</label>
      <div className="input-row">
        <input id="webhook-url" name="webhook" type="password" autoComplete="off" spellCheck={false} required placeholder="https://discord.com/api/webhooks/…" />
        <button type="submit" className="btn btn-primary" disabled={Boolean(action.busy)} aria-busy={action.busy === "save"}>{registered ? "교체" : "등록"}</button>
      </div>
      <small className="muted">저장 후 입력란을 비웁니다. URL은 서버에 암호화해 보관하며 화면에 다시 표시하지 않습니다.</small>
    </form>}
    <div className="actions">
      {registered && <button type="button" className="btn btn-ghost" disabled={Boolean(action.busy)} aria-busy={action.busy === "test"}
        onClick={() => action.run("test", "테스트 메시지를 보내는 중…", async report => {
          await api.discordTest();
          report("테스트 메시지를 한 건 보냈습니다. Discord 채널에서 수신을 확인하세요.", "ok");
        })}>테스트 메시지 보내기</button>}
      {mocked && <MockTag />}
    </div>
    <Status value={action.status || defaultStatus} />
  </Section>;
}

export default function Integrations({ authLost }) {
  const { data, error } = useLoad(api.integrations, authLost);
  if (error) return <Empty title="서비스 연결 상태를 불러오지 못했습니다">{describe(error)}</Empty>;
  if (!data) return <Loading />;
  return <><Github data={data.github} authLost={authLost} /><Discord initial={data.discord} authLost={authLost} /></>;
}
