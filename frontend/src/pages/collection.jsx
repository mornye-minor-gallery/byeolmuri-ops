import { useCallback, useEffect, useState } from "react";
import { api, sourceOf } from "../api.js";
import { describe } from "../messages.js";
import { useAction, useLoad } from "../requests.js";
import { Badge, Empty, Loading, MockTag, Status, Time, formatTime, formatWindow, number } from "../ui.jsx";

const LOOKBACK = [1, 3, 6, 12, 24, 48, 72, 168];
const POLL_MS = 5000;
const RUN_STATES = {
  queued: ["접수됨", "info"], running: ["실행 중", "info"], succeeded: ["성공", "ok"], failed: ["실패", "bad"],
};
const mocked = sourceOf() === "mock";

function duration(run) {
  if (!run.started_at) return "—";
  const seconds = Math.max(0, Math.round((run.finished_at || Date.now() / 1000) - run.started_at));
  return seconds < 60 ? seconds + "초" : Math.floor(seconds / 60) + "분 " + (seconds % 60) + "초";
}

function RunResult({ run }) {
  if (run.state === "succeeded") return run.issue_count === 0 ? <span className="muted">0건</span> : number.format(run.issue_count) + "건";
  if (run.state === "failed") return <span className="tone-bad">{describe(run.error)}</span>;
  return <span className="muted">{run.state === "running" ? "Play 조회 중…" : "실행 대기"}</span>;
}

function RunProgress({ run }) {
  const steps = ["queued", "running", run.state === "failed" ? "failed" : "succeeded"];
  const reached = steps.indexOf(run.state);
  return <div className="run-progress">
    <ol className="stepper" aria-label="수집 진행 상태">{steps.map((step, index) => {
      const [label, tone] = RUN_STATES[step];
      const status = index < reached ? "done" : index === reached ? "current" : "todo";
      return <li key={step} className={"step step-" + status + (index === reached ? " tone-" + tone : "")}
        aria-current={index === reached ? "step" : undefined}>{label}</li>;
    })}</ol>
    <p className="small muted">요청 {formatTime(run.requested_at)} · 소요 {duration(run)}</p>
  </div>;
}

function Panel({ title, children }) {
  return <section className="panel"><header className="panel-head"><h2>{title}</h2>{mocked && <MockTag />}</header>{children}</section>;
}

async function readSchedule() {
  const [config, health] = await Promise.all([api.config(), api.health()]);
  return { config, health };
}

function ScheduleForm({ initial, health, authLost }) {
  const [config, setConfig] = useState(initial);
  const [hours, setHours] = useState(initial.lookback_hours);
  const action = useAction(authLost);
  const last = health.last_play_success_at;
  const stale = last != null && Date.now() / 1000 - last >= 3600;
  const tone = last == null ? "warn" : stale ? config.collection_enabled ? "bad" : "warn" : "ok";
  const ranges = LOOKBACK.includes(config.lookback_hours) ? LOOKBACK : [config.lookback_hours, ...LOOKBACK];

  return <div className="stack">
    <div className="row-between">
      <div><strong>15분 간격 예약 수집</strong><p className="muted small">꺼져 있으면 예약과 수동 수집 모두 실행되지 않습니다.</p></div>
      <button type="button" className="switch" role="switch" aria-label="예약 수집" aria-checked={config.collection_enabled}
        disabled={!mocked || Boolean(action.busy)} onClick={() => action.run("toggle", "저장 중…", async report => {
          const saved = await api.patchConfig({ collection_enabled: !config.collection_enabled });
          setConfig(saved);
          report(saved.collection_enabled ? "예약 수집을 켰습니다." : "예약 수집을 껐습니다. 수동 수집도 실행되지 않습니다.", saved.collection_enabled ? "ok" : "warn");
        })}><span className="switch-thumb" /></button>
    </div>
    <form className="inline-form" onSubmit={event => {
      event.preventDefault();
      if (!mocked || hours === config.lookback_hours) return;
      void action.run("range", "저장 중…", async report => {
        const saved = await api.patchConfig({ lookback_hours: hours });
        setConfig(saved);
        setHours(saved.lookback_hours);
        report("조회 범위를 " + saved.lookback_hours + "시간으로 저장했습니다. 다음 실행부터 적용됩니다.", "ok");
      });
    }}>
      <label htmlFor="lookback">조회 범위</label>
      <div className="input-row">
        <select id="lookback" disabled={!mocked || Boolean(action.busy)} value={hours} onChange={event => setHours(Number(event.target.value))}>
          {ranges.map(value => <option key={value} value={value}>{value < 24 || !LOOKBACK.includes(value) ? value + "시간" : value / 24 + "일 (" + value + "시간)"}</option>)}
        </select>
        <button type="submit" className="btn btn-ghost" aria-busy={action.busy === "range"} disabled={!mocked || Boolean(action.busy) || hours === config.lookback_hours}>범위 저장</button>
      </div>
    </form>
    <div className="kv"><span>마지막 실제 Play 수집 성공</span><strong>{last ? formatTime(last, { full: true }) + " KST" : "기록 없음"}</strong>
      <Badge tone={tone}>{last == null ? "수집 기록 없음" : stale ? "오래됨" : "최신"}</Badge></div>
    <Status value={action.status} />
  </div>;
}

function ManualRun({ authLost, refreshHistory }) {
  const request = useAction(authLost);
  const [pending, setPending] = useState(null);
  const [run, setRun] = useState(null);
  const [progressStatus, setProgressStatus] = useState(null);

  useEffect(() => {
    if (!pending) return;
    let active = true;
    let timer;
    async function poll() {
      try {
        const result = await api.getRun(pending);
        if (!active) return;
        setRun(result);
        if (result.state === "succeeded") {
          setProgressStatus({ tone: "ok", text: result.issue_count === 0
            ? "수집에 성공했습니다. 이 구간에서 보고된 크래시는 0건입니다."
            : "수집에 성공했습니다. " + result.issue_count + "건을 갱신했습니다. " + formatWindow(result.window_start, result.window_end) });
        } else if (result.state === "failed") {
          setProgressStatus({ tone: "bad", text: "수집 실패: " + describe(result.error) });
        } else {
          timer = setTimeout(poll, POLL_MS);
          return;
        }
        setPending(null);
        refreshHistory();
      } catch (error) {
        if (!active || authLost(error)) return;
        setProgressStatus({ tone: "bad", text: "진행 상태를 확인하지 못했습니다. " + describe(error) });
        setPending(null);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [pending, refreshHistory, authLost]);

  return <div className="stack">
    <p className="muted">{mocked
      ? "설정된 조회 범위로 수집 요청을 접수합니다. 수집기는 다음 실행 때(최대 15분 간격) 대기 요청을 하나씩 처리합니다."
      : "현재는 OCI 워커의 예약 수집이 실행됩니다."}</p>
    <div><button type="button" className="btn btn-primary" disabled={!mocked || Boolean(request.busy || pending)} onClick={() => {
      setProgressStatus(null);
      setRun(null);
      void request.run("run", "수집을 요청하는 중…", async report => {
        const accepted = await api.requestRun();
        report("수집이 접수되었습니다. 수집기가 다음 실행 때 처리합니다.", "info");
        setPending(accepted.id);
        refreshHistory();
      });
    }}>지금 수집</button></div>
    {run && <RunProgress run={run} />}
    <Status value={progressStatus || request.status} />
  </div>;
}

function HistoryTable({ runs }) {
  if (!runs.length) return <Empty title="실행 기록이 없습니다">수집이 실행되면 최근 기록이 표시됩니다.</Empty>;
  return <div className="table-wrap"><table className="data-table">
    <thead><tr>{["상태", "요청", "구분", "소요", "조회 구간", "결과"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{runs.map(run => {
      const [label, tone] = RUN_STATES[run.state] || [run.state, "idle"];
      return <tr key={run.id}><td><Badge tone={tone}>{label}</Badge></td><td><Time value={run.requested_at} /></td>
        <td>{run.requested_by === "timer" ? "예약" : "수동"}</td><td>{duration(run)}</td>
        <td className="small">{formatWindow(run.window_start, run.window_end)}</td><td className="col-result"><RunResult run={run} /></td></tr>;
    })}</tbody>
  </table></div>;
}

export default function Collection({ authLost }) {
  const schedule = useLoad(readSchedule, authLost);
  const [revision, setRevision] = useState(0);
  const refreshHistory = useCallback(() => setRevision(value => value + 1), []);
  const loadHistory = useCallback(() => api.runs(), [revision]);
  const history = useLoad(loadHistory, authLost);

  return <>
    <div className="notice">{mocked
      ? "모의 미리보기에서는 예약 설정 변경과 수집 요청을 연습할 수 있습니다."
      : "운영 화면에서 예약 설정과 실행 내역을 조회할 수 있습니다. 수집 설정 변경과 수동 실행은 준비 중입니다."}</div>
    <div className="grid gap-4 md:grid-cols-2">
      <Panel title="예약 수집">{schedule.error ? <Empty title="수집 설정을 불러오지 못했습니다">{describe(schedule.error)}</Empty>
        : !schedule.data ? <Loading shape="line" /> : <ScheduleForm initial={schedule.data.config} health={schedule.data.health} authLost={authLost} />}</Panel>
      <Panel title="지금 수집"><ManualRun authLost={authLost} refreshHistory={refreshHistory} /></Panel>
    </div>
    <Panel title="최근 실행">{history.error ? <Empty title="실행 기록을 불러오지 못했습니다">{describe(history.error)}</Empty>
      : !history.data ? <Loading shape="table" /> : <HistoryTable runs={history.data} />}</Panel>
  </>;
}
