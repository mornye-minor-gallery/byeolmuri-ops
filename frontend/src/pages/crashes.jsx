import { useEffect, useRef, useState } from "react";
import { api, sourceOf } from "../api.js";
import { describe } from "../messages.js";
import { useLoad } from "../requests.js";
import { Empty, Icon, Loading, MockTag, Time, formatTime, formatWindow, number } from "../ui.jsx";

const ISSUES_URL = "https://github.com/mornye-minor-gallery/PetAI/issues/";
const savedFilters = { query: "", type: "all", github: "all", sort: "reports" };
const SORTS = {
  reports: (a, b) => b.issue.report_count - a.issue.report_count,
  users: (a, b) => b.issue.affected_users - a.issue.affected_users,
  recent: (a, b) => String(b.issue.last_report_at || "").localeCompare(String(a.issue.last_report_at || "")),
};
const issueTitle = issue => issue.cause || issue.error_type;

function GithubLink({ issueNumber }) {
  return <a className="gh-link" href={ISSUES_URL + issueNumber} target="_blank" rel="noopener" onClick={event => event.stopPropagation()}>#{issueNumber}</a>;
}

function GithubCell({ item }) {
  if (item.github_issue_number) return <GithubLink issueNumber={item.github_issue_number} />;
  const publications = { held: "등록 보류", creating: "등록 중", uncertain: "등록 확인 중", retry: "등록 재시도" };
  const analyses = { review: "연결 후보", draft: "초안 있음", retry: "재시도 대기" };
  return <span className="muted">{publications[item.publication?.state] || analyses[item.analysis?.state] || "미연결"}</span>;
}

function Analysis({ result }) {
  if (result?.state === "review") return <section className="sheet-analysis"><h3>기존 이슈 후보</h3>
    <ul>{result.candidates.map(id => <li key={id}><GithubLink issueNumber={id} /></li>)}</ul></section>;
  if (result?.state === "draft") return <section className="sheet-analysis"><h3>이슈 초안</h3>
    <strong>{result.draft.title}</strong><p className="draft-copy">{result.draft.body}</p></section>;
  if (result?.state === "retry") return <section className="sheet-analysis"><h3>분석 재시도 대기</h3><p>{describe(result.error)}</p></section>;
  return null;
}

function Publication({ result }) {
  if (!result) return null;
  const labels = { held: "등록 보류", retry: "등록 재시도 대기", creating: "GitHub 등록 중", uncertain: "GitHub 등록 확인 중", linked: "기존 GitHub 이슈 연결됨", published: "GitHub 자동 등록됨" };
  const notifications = { pending: "Discord 전송 대기", sending: "Discord 전송 중", uncertain: "Discord 전송 결과 미확인", sent: "Discord 알림 발송 완료" };
  return <section className="sheet-analysis"><h3>자동 등록</h3><strong>{labels[result.state]}</strong>
    {result.reason && <p>{describe(result.reason)}</p>}
    {result.notification_state && <p>{notifications[result.notification_state]}</p>}
    {result.notification_error && <p>{describe(result.notification_error)}</p>}
  </section>;
}

function WindowSummary({ items, run }) {
  const windows = new Set(items.map(item => item.window_start + "|" + item.window_end));
  if (windows.size > 1) return <p className="window-note warn">집계 구간이 서로 다른 항목 {windows.size}종이 섞여 있어 합계를 표시하지 않습니다. 각 행의 구간을 확인하세요.</p>;
  const window = items[0] || run;
  if (!window) return null;
  return <p className="window-note">집계 구간 {formatWindow(window.window_start, window.window_end)}
    {items.length > 0 && " · 합계 " + number.format(items.reduce((sum, item) => sum + item.issue.report_count, 0)) + "건"}
  </p>;
}

function CrashTable({ items, base }) {
  if (!items.length) return <Empty title="조건에 맞는 크래시가 없습니다">검색어나 필터를 바꿔 보세요.</Empty>;
  return <div className="table-wrap"><table className="data-table crash-table">
    <thead><tr>
      <th scope="col">크래시</th><th scope="col" className="num">발생</th><th scope="col" className="num">영향 사용자</th>
      <th scope="col">앱 버전</th><th scope="col">마지막 관측</th><th scope="col">GitHub</th>
    </tr></thead>
    <tbody>{items.map(item => {
      const { issue } = item;
      const href = base + "/" + encodeURIComponent(issue.play_id);
      return <tr key={issue.play_id} onClick={() => { location.hash = href; }}>
        <td className="col-title">
          <div className="crash-title"><TypeChip issue={issue} /><a className="crash-link" href={href}><strong>{issueTitle(issue)}</strong></a></div>
          <div className="crash-sub">{issue.location || "위치 정보 없음"}</div>
        </td>
        <td className="num">{number.format(issue.report_count)}</td><td className="num">{number.format(issue.affected_users)}</td>
        <td>{issue.version_code ? "v" + issue.version_code : "—"}</td><td><Time value={issue.last_report_at} /></td>
        <td><GithubCell item={item} /></td>
      </tr>;
    })}</tbody>
  </table></div>;
}

function TypeChip({ issue }) {
  return <span className={"type-chip type-" + issue.error_type.toLowerCase()}>{issue.error_type}</span>;
}

function Field({ label, children }) {
  return <div className="field"><dt>{label}</dt><dd>{children}</dd></div>;
}

function CrashDetail({ item, base }) {
  const dialog = useRef(null);
  const { issue } = item;
  const playOrigin = sourceOf() === "mock" ? "https://example.invalid/" : "https://play.google.com/";
  const playUrl = issue.issue_url?.startsWith(playOrigin) ? issue.issue_url : null;
  const close = () => { location.hash = base; };

  useEffect(() => {
    const sheet = dialog.current;
    const trigger = document.activeElement;
    sheet.showModal();
    return () => {
      sheet.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  return <dialog ref={dialog} className="sheet" aria-labelledby="sheet-title"
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right) close();
    }}>
    <header className="sheet-head">
      <div><TypeChip issue={issue} /><h2 id="sheet-title">{issueTitle(issue)}</h2><p className="mono">{issue.location || "위치 정보 없음"}</p></div>
      <button type="button" className="icon-btn" aria-label="닫기" onClick={close} autoFocus><Icon name="close" /></button>
    </header>
    <div className="sheet-window"><span>집계 구간</span><strong>{formatWindow(item.window_start, item.window_end)}</strong>
      <small>아래 수치는 이 구간 기준이며 다른 구간의 수치와 합산하지 않습니다.</small>
    </div>
    <div className="sheet-metrics">
      <div><span>발생</span><strong>{number.format(issue.report_count)}</strong><small>건</small></div>
      <div><span>영향 사용자</span><strong>{number.format(issue.affected_users)}</strong><small>명</small></div>
    </div>
    <dl className="fields">
      <Field label="마지막 관측">{formatTime(issue.last_report_at, { full: true })} KST</Field>
      <Field label="앱 버전">{issue.version_code ? "versionCode " + issue.version_code : "—"}</Field>
      <Field label="Play 이슈 ID"><span className="mono">{issue.play_id.split("/").pop()}</span></Field>
      <Field label="GitHub 이슈">{item.github_issue_number ? "#" + item.github_issue_number : "연결되지 않음"}</Field>
    </dl>
    <Analysis result={item.analysis} /><Publication result={item.publication} />
    <div className="sheet-actions">
      {playUrl ? <a className="btn btn-primary" href={playUrl} target="_blank" rel="noopener">Play Console에서 보기<Icon name="external" size={14} /></a>
        : <span className="muted">Play Console 링크 없음</span>}
      {item.github_issue_number && <a className="btn btn-ghost" href={ISSUES_URL + item.github_issue_number} target="_blank" rel="noopener">
        PetAI 이슈 #{item.github_issue_number}<Icon name="external" size={14} />
      </a>}
    </div>
  </dialog>;
}

async function allIncidents() { return { incidents: await api.incidents() }; }

function Observations({ scope, selected, authLost, refresh }) {
  const base = scope ? "#/crashes/" + scope : "#/crashes";
  const [filters, setFilters] = useState(() => scope ? {
    query: "", type: "CRASH", github: scope === "latest-unlinked" ? "unlinked" : "all", sort: "users",
  } : { ...savedFilters });
  const { data, error } = useLoad(scope ? api.observations : allIncidents, authLost);
  const setFilter = (name, value) => {
    if (!scope) savedFilters[name] = value;
    setFilters(current => ({ ...current, [name]: value }));
  };
  const panelTitle = scope === "latest-unlinked" ? "최신 집계 · GitHub 미연결" : scope ? "최신 Play 집계" : "Play 크래시";
  const collection = <a className="btn btn-ghost" href="#/collection">수집 화면으로</a>;
  const items = data?.incidents;
  const query = filters.query.trim().toLowerCase();
  const filtered = items?.filter(({ issue, github_issue_number }) =>
    (filters.type === "all" || issue.error_type === filters.type)
    && (filters.github === "all" || (filters.github === "linked") === Boolean(github_issue_number))
    && (!query || [issue.cause, issue.location, issue.play_id].some(value => value?.toLowerCase().includes(query))),
  ).sort(SORTS[filters.sort]);
  let playId;
  try { playId = selected && decodeURIComponent(selected); } catch { /* Malformed URL. */ }
  const item = playId && items?.find(entry => entry.issue.play_id === playId && (scope !== "latest-unlinked" || !entry.github_issue_number));
  const select = (label, key, options) => <label className="select"><span className="sr-only">{label}</span>
    <select value={filters[key]} onChange={event => setFilter(key, event.target.value)}>
      {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select></label>;

  return <>
    {scope && playId && items?.length > 0 && !item && <p className="notice subtle">
      선택한 크래시는 현재 집계에 없습니다. <a href={"#/crashes/" + encodeURIComponent(playId)}>저장된 장애 상세 보기</a>
    </p>}
    <section className="panel">
      <header className="panel-head"><h2>{panelTitle}</h2>{sourceOf() === "mock" && <MockTag />}</header>
      {error ? <Empty title="크래시 목록을 불러오지 못했습니다" action={<button type="button" className="btn btn-ghost" onClick={refresh}>다시 시도</button>}>{describe(error)}</Empty>
        : !data ? <Loading shape="table" />
        : items === null ? <Empty title="최신 Play 집계를 기다리는 중입니다" action={collection}>수집 화면에서 마지막 실행 상태를 확인하세요.</Empty>
        : items.length === 0 ? <Empty title="수집된 크래시가 없습니다" action={collection}>최근 수집 구간에서 Play가 보고한 크래시가 없거나 아직 수집하지 않았습니다. 수집 화면에서 상태를 확인하세요.</Empty>
        : <>
          <div className="toolbar">
            <input type="search" className="search" placeholder="원인, 위치, ID 검색" aria-label="크래시 검색" value={filters.query} onChange={event => setFilter("query", event.target.value)} />
            {!scope && select("유형", "type", [["all", "모든 유형"], ...[...new Set(items.map(item => item.issue.error_type))].map(type => [type, type])])}
            {scope !== "latest-unlinked" && select("GitHub 연결", "github", [["all", "GitHub 전체"], ["linked", "이슈 연결됨"], ["unlinked", "미연결"]])}
            {select("정렬", "sort", [["reports", "발생 많은 순"], ["users", "영향 사용자 순"], ["recent", "최근 관측 순"]])}
          </div>
          <WindowSummary items={filtered} run={data.run} />
          <CrashTable items={filtered} base={base} />
        </>}
    </section>
    {item && <CrashDetail key={playId} item={item} base={base} />}
  </>;
}

export default function Crashes({ params: [first, observationId], authLost, refresh }) {
  const scope = first === "latest" || first === "latest-unlinked" ? first : null;
  return <Observations key={scope || "saved"} scope={scope} selected={scope ? observationId : first} authLost={authLost} refresh={refresh} />;
}
