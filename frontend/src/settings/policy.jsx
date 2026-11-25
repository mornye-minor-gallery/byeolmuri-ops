import { useRef, useState } from "react";
import { api } from "../api.js";
import { describe } from "../messages.js";
import { useAction, useLoad } from "../requests.js";
import { Empty, Loading, Status, formatTime } from "../ui.jsx";
import { Section } from "./section.jsx";

function Field({ id, label, hint, children }) {
  return <div className="policy-row">
    <div className="policy-field-label"><label htmlFor={id}>{label}</label><p className="muted" id={id + "-hint"}>{hint}</p></div>
    {children}
  </div>;
}

function PolicyForm({ initial, authLost }) {
  const [updatedAt, setUpdatedAt] = useState(initial.updated_at);
  const form = useRef(null);
  const action = useAction(authLost);
  const read = () => {
    const data = new FormData(form.current);
    return { enabled: data.has("enabled"), min_users: Number(data.get("users")), daily_limit: Number(data.get("limit")) };
  };
  const numeric = (id, name, value) => <input type="number" id={id} name={name} aria-describedby={id + "-hint"}
    min={1} max={Number.MAX_SAFE_INTEGER} step={1} required inputMode="numeric" defaultValue={value} disabled={Boolean(action.busy)} />;

  return <form ref={form} className="policy-form" onChange={() => action.report("")} onSubmit={event => {
    event.preventDefault();
    const draft = read();
    void action.run("save", "저장 중…", async report => {
      const saved = await api.saveIssuePolicy(draft);
      setUpdatedAt(saved.updated_at);
      report("정책을 저장했습니다. 다음 발행 워커 실행부터 적용됩니다.", "ok");
    });
  }}>
    <div className="policy-fields">
      <Field id="issue-enabled" label="자동 등록" hint="새 GitHub 이슈 생성을 제어합니다. 이미 생성된 이슈의 알림은 계속 처리합니다.">
        <input id="issue-enabled" name="enabled" type="checkbox" role="switch" defaultChecked={initial.policy.enabled}
          aria-describedby="issue-enabled-hint" disabled={Boolean(action.busy)} />
      </Field>
      <Field id="issue-min-users" label="최소 영향 사용자" hint="같은 기종에서도 Play가 서로 다른 사용자로 집계하면 포함합니다.">
        {numeric("issue-min-users", "users", initial.policy.min_users)}
      </Field>
      <Field id="issue-daily-limit" label="최근 24시간 신규 등록 상한" hint="생성 결과를 확인 중인 이슈도 상한에 포함합니다.">
        {numeric("issue-daily-limit", "limit", initial.policy.daily_limit)}
      </Field>
    </div>
    <div className="policy-footer">
      <p className="muted small">{updatedAt ? "마지막 저장 " + formatTime(updatedAt, { full: true }) + " KST" : "기본 정책 적용 중"}</p>
      <div className="actions">
        <button type="button" className="btn btn-ghost" disabled={Boolean(action.busy)} aria-busy={action.busy === "preview"} onClick={() => {
          if (!form.current.reportValidity()) return;
          const draft = read();
          void action.run("preview", "현재 관측 데이터로 계산 중…", async report => {
            const result = await api.previewIssuePolicy(draft);
            report("집계 조건에 맞는 초안 " + result.eligible + "건 · 신규 등록 최대 " + Math.min(result.eligible, result.available_slots)
              + "건. 워커가 실행될 때 GitHub 중복을 다시 확인합니다.");
          });
        }}>영향 미리보기</button>
        <button type="submit" className="btn btn-primary" disabled={Boolean(action.busy)} aria-busy={action.busy === "save"}>정책 저장</button>
      </div>
    </div>
    <Status value={action.status} />
  </form>;
}

export default function Policy({ authLost, refresh }) {
  const { data, error } = useLoad(api.issuePolicy, authLost);
  if (error) return <Empty title="이슈 정책을 불러오지 못했습니다" action={<button type="button" className="btn" onClick={refresh}>다시 시도</button>}>{describe(error)}</Empty>;
  if (!data) return <Loading />;
  return <Section title="이슈 정책" description="Play 크래시의 GitHub 자동 등록 기준을 설정합니다.">
    <PolicyForm initial={data} authLost={authLost} />
  </Section>;
}
