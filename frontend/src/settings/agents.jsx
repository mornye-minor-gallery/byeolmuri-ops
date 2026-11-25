import { useRef, useState } from "react";
import { api, sourceOf } from "../api.js";
import { describe } from "../messages.js";
import { useAction, useLoad } from "../requests.js";
import { Badge, Empty, Loading, MockTag, Status } from "../ui.jsx";
import { Section } from "./section.jsx";

const PROVIDERS = { openai: "OpenAI", gemini: "Gemini", compatible: "OpenAI 호환 서버" };

function AgentRow({ agent, check, edit, updateCheck, report, authLost, saving }) {
  const action = useAction(authLost);
  const [label, tone] = !check ? ["모델 목록 미확인", "idle"] : check.error ? ["확인 실패", "bad"]
    : check.state === "available" ? ["모델 목록에 있음", "ok"] : ["모델 없음", "warn"];
  return <li>
    <div className="agent-main">
      <strong>{agent.id}</strong>
      <span className="muted small">{PROVIDERS[agent.provider]} · <span className="mono">{agent.model_id}</span></span>
      {agent.provider === "compatible" && <span className="muted small mono">{agent.base_url}</span>}
    </div>
    <div className="agent-states">
      <Badge tone={tone}>{label}</Badge><Badge>추론 상태 API 없음</Badge>
      {agent.has_api_key ? <Badge tone="ok">키 등록됨</Badge> : agent.provider !== "compatible" && <Badge tone="warn">키 없음</Badge>}
    </div>
    <div className="agent-actions">
      <button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={edit}>편집</button>
      <button type="button" className="btn btn-ghost btn-sm" aria-label={agent.id + " 모델 목록 확인"}
        disabled={saving || Boolean(action.busy)} aria-busy={Boolean(action.busy)}
        onClick={() => action.run("check", null, async () => {
          report(agent.id + " 모델 목록 확인 중…");
          try {
            const result = await api.agentCheck(agent.id);
            updateCheck(agent.id, result);
            report(result.state === "available" ? result.model_id + " 모델이 목록에 있습니다."
              : result.model_id + " 모델이 목록에 없습니다. 모델 ID를 확인해 주세요.", result.state === "available" ? "ok" : "warn");
          } catch (error) {
            if (!authLost(error)) {
              updateCheck(agent.id, { error: error.code });
              report(describe(error), "bad");
            }
          }
        })}>모델 목록 확인</button>
    </div>
  </li>;
}

function Field({ label, id, hint, children }) {
  return <div className="form-field"><label htmlFor={id}>{label}</label>{children}{hint && <small className="muted">{hint}</small>}</div>;
}

const formValues = agent => ({
  id: agent?.id || "", provider: agent?.provider || "openai", model: agent?.model_id || "", base: agent?.base_url || "", key: "",
});

function AgentSettings({ data, authLost }) {
  const [agents, setAgents] = useState(data.agents);
  const [checks, setChecks] = useState({});
  const [listStatus, setListStatus] = useState(null);
  const [form, setForm] = useState(() => formValues());
  const [editing, setEditing] = useState(null);
  const [usingPreset, setUsingPreset] = useState(false);
  const idInput = useRef(null);
  const modelInput = useRef(null);
  const action = useAction(authLost);

  const compatible = form.provider === "compatible";
  const normalizedBase = form.base.trim().replace(/\/+$/, "");
  const plainHttp = compatible && normalizedBase.startsWith("http:");
  const hasKey = editing?.has_api_key && editing.provider === form.provider && (!compatible || editing.base_url === normalizedBase);
  const keyEnabled = data.api_key_storage_ready && !plainHttp;
  const canSave = data.api_key_storage_ready || compatible || hasKey;
  const hint = !data.api_key_storage_ready && !compatible ? "서버에 API 키 암호화 설정이 필요합니다."
    : plainHttp ? "HTTP 주소에는 API 키를 저장하지 않습니다."
      : "저장할 때 추론을 호출하지 않습니다. 키는 서버에 암호화해 보관하며 다시 표시하지 않습니다.";

  function fill(agent = null, preset = false) {
    setEditing(preset ? null : agent);
    setUsingPreset(preset);
    setForm(formValues(agent));
    action.report("");
  }
  function change(event) {
    const { name, value } = event.target;
    setForm(current => ({ ...current, [name]: value, key: name === "key" ? value : name === "provider" || name === "base" ? "" : current.key }));
  }
  function reportList(text, tone = "idle") { setListStatus({ text, tone }); }

  return <>
    <Section title="등록된 에이전트" description="모델 목록 확인은 제공자의 /models 응답에서 등록 모델을 찾는 점검이며, 실제 추론 성공 여부와는 별개입니다.">
      {sourceOf() === "mock" && <div><MockTag /></div>}
      <ul className="agent-list">{agents.length ? agents.map(agent => <AgentRow key={agent.id} agent={agent} check={checks[agent.id]}
        edit={() => { fill(agent); modelInput.current?.focus(); }}
        updateCheck={(id, result) => setChecks(current => ({ ...current, [id]: result }))}
        report={reportList} authLost={authLost} saving={Boolean(action.busy)} />)
        : <li className="agent-empty">등록된 에이전트가 없습니다.</li>}</ul>
      <Status value={listStatus} />
    </Section>
    <Section title={editing ? editing.id + " 편집" : usingPreset ? "Qwen 프리셋" : "새 에이전트"}>
      <form className="agent-form" onSubmit={event => {
        event.preventDefault();
        if (!canSave || action.busy) return;
        const payload = { provider: form.provider, model_id: form.model.trim() };
        if (compatible) payload.base_url = form.base.trim();
        if (keyEnabled && form.key.trim()) payload.api_key = form.key.trim();
        setForm(current => ({ ...current, key: "" }));
        void action.run("save", "저장 중…", async report => {
          const saved = await api.agentSave(form.id.trim(), payload);
          setAgents(current => [...current.filter(agent => agent.id !== saved.id), saved].sort((left, right) => left.id.localeCompare(right.id)));
          setChecks(current => ({ ...current, [saved.id]: undefined }));
          fill(saved);
          report(saved.id + " 설정을 저장했습니다. 모델 목록 확인으로 연결을 점검하세요.", "ok");
        });
      }}>
        {data.qwen_preset && <div className="actions">
          <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(action.busy)} onClick={() => {
            const existing = agents.find(agent => agent.id === data.qwen_preset.id);
            fill(existing || data.qwen_preset, !existing);
            modelInput.current?.focus();
          }}>OCI Qwen 프리셋 불러오기</button>
        </div>}
        <fieldset disabled={Boolean(action.busy)} className="form-grid">
          <Field label="등록 이름" id="agent-id" hint="영문 소문자, 숫자, 하이픈">
            <input ref={idInput} id="agent-id" name="id" type="text" maxLength={48} pattern={"[a-z0-9][a-z0-9\\-]{0,47}"} autoComplete="off"
              spellCheck={false} placeholder="예: analysis-openai" required readOnly={Boolean(editing)} value={form.id} onChange={change} />
          </Field>
          <Field label="제공자" id="agent-provider">
            <select id="agent-provider" name="provider" value={form.provider} onChange={change}>
              {Object.entries(PROVIDERS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
          <Field label="모델 ID" id="agent-model">
            <input ref={modelInput} id="agent-model" name="model" type="text" maxLength={200} autoComplete="off" spellCheck={false}
              required value={form.model} onChange={change} />
          </Field>
          {compatible && <Field label="Base URL" id="agent-base" hint="서버에서 허용한 주소만 저장할 수 있습니다.">
            <input id="agent-base" name="base" type="url" maxLength={300} autoComplete="off" spellCheck={false}
              placeholder="https://" required value={form.base} onChange={change} />
          </Field>}
          {keyEnabled && <Field label="API 키" id="agent-key">
            <input id="agent-key" name="key" type="password" maxLength={1024} autoComplete="new-password" spellCheck={false}
              required={!compatible && !hasKey} placeholder={hasKey ? "저장된 키 유지 (변경할 때만 입력)" : ""} value={form.key} onChange={change} />
          </Field>}
        </fieldset>
        <p className="muted small">{hint}</p>
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={!canSave || Boolean(action.busy)}
            aria-busy={Boolean(action.busy)}>{editing ? "설정 저장" : "에이전트 등록"}</button>
          {(editing || usingPreset) && <button type="button" className="btn btn-ghost" disabled={Boolean(action.busy)}
            onClick={() => { fill(); idInput.current?.focus(); }}>새 에이전트</button>}
        </div>
        <Status value={action.status} />
      </form>
    </Section>
  </>;
}

export default function Agents({ authLost }) {
  const { data, error } = useLoad(api.agents, authLost);
  if (error) return <Empty title="분석 에이전트를 불러오지 못했습니다">{describe(error)}</Empty>;
  if (!data) return <Loading />;
  return <AgentSettings data={data} authLost={authLost} />;
}
