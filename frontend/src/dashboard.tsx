import { useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Build, DashboardIO, Health, Incident, Observations, OpsData } from './model';
import './dashboard.css';

const downloads = '/build-assets/#downloads';
const latestCrashes = '#/crashes/latest';
const unlinkedCrashes = '#/crashes/latest-unlinked';
const displayNumber = new Intl.NumberFormat('ko-KR');

function Metric({ label, value, detail, href }: {
  label: string; value: ReactNode; detail: ReactNode; href?: string;
}) {
  const Tag = href ? 'a' : 'div';
  return (
    <Tag href={href} className="dashboard-metric grid content-start gap-2 px-4 py-4 text-center no-underline sm:px-5 sm:py-5">
      <span className="muted text-sm font-semibold">{label}</span>
      <strong className="dashboard-value tabular-nums">{value}</strong>
      <span className="dashboard-legend">{detail}</span>
    </Tag>
  );
}

function issueState(item: Incident) {
  if (item.github_issue_number) return `#${item.github_issue_number}`;
  if (item.analysis?.state === 'review') return '연결 후보';
  switch (item.publication?.state) {
    case 'held': return '등록 보류';
    case 'creating': return '등록 중';
    case 'uncertain': return '등록 확인 중';
    case 'retry': return '등록 재시도 대기';
    default: return item.analysis?.state === 'draft' ? '초안 있음' : '미연결';
  }
}

function CrashList({ items, navigable }: { items: Incident[] | null | undefined; navigable: boolean }) {
  const shown = [...(items ?? [])].sort((a, b) =>
    b.issue.affected_users - a.issue.affected_users
    || b.issue.report_count - a.issue.report_count
    || a.issue.play_id.localeCompare(b.issue.play_id)).slice(0, 5);
  return (
    <section className="panel dashboard-data" aria-labelledby="dashboard-crashes">
      <header className="panel-head">
        <h2 id="dashboard-crashes">영향 사용자가 많은 크래시</h2>
        {items && navigable && <a href="#/crashes" className="link-more">전체 보기 <span aria-hidden="true">›</span></a>}
      </header>
      {!items && <p className="muted px-5 py-5 text-sm">표시할 Play 집계가 없습니다.</p>}
      {items?.length === 0 && <p className="muted px-5 py-5 text-sm">이 구간에 관측된 크래시가 없습니다.</p>}
      {shown.length > 0 && <div className="table-wrap"><table className="data-table">
        <thead><tr>
          <th scope="col">크래시</th>
          <th scope="col">발생 건수</th>
          <th scope="col">영향 사용자 추정치</th>
          <th scope="col">관측 버전</th>
          <th scope="col">GitHub</th>
        </tr></thead>
        <tbody>{shown.map((item) => (
          <tr key={item.issue.play_id}>
            <td>
              {navigable ? <a href={latestCrashes + '/' + encodeURIComponent(item.issue.play_id)}>{item.issue.cause || item.issue.error_type}</a>
                : <strong>{item.issue.cause || item.issue.error_type}</strong>}
              <small className="muted mono">{item.issue.location || '위치 정보 없음'}</small>
            </td>
            <td data-label="발생 건수" className="tabular-nums">{displayNumber.format(item.issue.report_count)}건</td>
            <td data-label="영향 사용자 추정치" className="tabular-nums">{displayNumber.format(item.issue.affected_users)}명</td>
            <td data-label="관측 버전">{item.issue.version_code ?? '—'}</td>
            <td data-label="GitHub">{issueState(item)}</td>
          </tr>
        ))}</tbody>
      </table></div>}
    </section>
  );
}

function TeamResources({ build, catalogUnavailable, date }: {
  build: Build | null | undefined; catalogUnavailable: boolean; date: DashboardIO['date'];
}) {
  return (
    <section className="panel" aria-labelledby="dashboard-resources">
      <header className="panel-head"><h2 id="dashboard-resources">팀 운영 자료</h2></header>
      <div className="dashboard-services">
        <a href={downloads} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 px-5 py-3 no-underline">
          <strong className="text-sm">빌드 다운로드</strong>
          <span className="dashboard-legend">
            {catalogUnavailable ? '카탈로그 조회 실패' : build ? <><span className="mono">{build.release}</span> · {date(build.created_at)}</>
              : build === null ? '게시된 묶음 없음' : '최신 게시 버전 확인 중'}
          </span>
        </a>
        <a href="/graphic-assets/" className="flex items-center justify-between gap-5 px-5 py-3 no-underline">
          <strong className="text-sm">그래픽 에셋</strong><span className="muted" aria-hidden="true">›</span>
        </a>
        <a href="/architecture/" className="flex items-center justify-between gap-5 px-5 py-3 no-underline">
          <strong className="text-sm">아키텍처 지도</strong><span className="muted" aria-hidden="true">›</span>
        </a>
      </div>
    </section>
  );
}

function healthDetail(health: Health, io: DashboardIO) {
  if (health.last_run?.state === 'failed') return '최근 수집 실패 · ' + io.describe(health.last_run.error);
  if (health.redis === 'unavailable') return 'Redis 연결 실패';
  if (health.publish_error) return 'Redis 발행 실패 · ' + io.describe(health.publish_error);
  if (health.redis === 'unconfigured') return 'Redis 설정 필요';
  if (!health.collection_enabled) return '예약 수집 꺼짐';
  if (health.play_collection_stale) return '최신 Play 관측을 확인하세요';
  return '대기 이벤트가 지연되고 있습니다';
}

function observationLabel(observations: Observations | undefined, io: DashboardIO) {
  if (!observations) return 'Play 집계 조회 불가';
  if (!observations.run) return 'Play 수집 기록 없음';
  const window = io.window(observations.run.window_start, observations.run.window_end);
  return observations.incidents ? `Play 관측 구간 ${window}` : `다음 Play 집계 대기 · 마지막 구간 ${window}`;
}

function Dashboard({ io }: { io: DashboardIO }) {
  const [attempt, setAttempt] = useState(0);
  const [ops, setOps] = useState<OpsData | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [opsError, setOpsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [build, setBuild] = useState<Build | null>();
  const [catalogUnavailable, setCatalogUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    io.loadOps().then((data) => {
      if (!active) return;
      setOps(data);
      setCachedAt(null);
      setLoading(false);
    }, (error: unknown) => {
      if (!active || io.authLost(error)) return;
      const previous = io.cached();
      setOps(previous);
      setCachedAt(previous?.at ?? null);
      setOpsError(io.describe(error));
      setLoading(false);
    });
    io.loadBuild().then((result) => {
      if (active) setBuild(result);
    }, () => {
      if (active) setCatalogUnavailable(true);
    });
    return () => { active = false; };
  }, [attempt, io]);

  const refresh = () => {
    setLoading(true);
    setOpsError(null);
    setBuild(undefined);
    setCatalogUnavailable(false);
    setAttempt((value) => value + 1);
  };
  const items = ops?.observations.incidents;
  const health = ops?.health;
  const lastPlay = ops?.observations.run?.finished_at ?? health?.last_play_success_at;
  const status = opsError ? '운영 상태를 불러오지 못했습니다'
    : !health ? '운영 상태 확인 중'
    : health.status === 'ok' && health.collection_enabled && health.last_run?.state !== 'failed'
      ? '정상 운영 중' : healthDetail(health, io);
  const tone = opsError || health?.last_run?.state === 'failed' || health?.redis === 'unavailable'
    ? 'bad' : health?.status === 'ok' && health.collection_enabled ? 'ok' : health ? 'warn' : 'idle';

  return (
    <div className="grid gap-4" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="dashboard-status grid gap-1">
          <p role="status" className="flex items-center gap-2 text-sm font-semibold">
            <span className={'dot tone-' + tone} aria-hidden="true" />{status}
          </p>
          {opsError && <p className="muted text-sm">{opsError}{cachedAt !== null && ` · 마지막 확인 ${io.date(cachedAt, { full: true })} KST`}</p>}
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={refresh} disabled={loading}>새로고침</button>
      </div>
      <div className="grid gap-2">
        <p className="dashboard-legend">
          {loading && !ops ? 'Play 관측 구간 확인 중' : observationLabel(ops?.observations, io)}
        </p>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Metric label="크래시 그룹" value={items ? displayNumber.format(items.length) : '—'} detail="Play 오류 그룹" href={items && !opsError ? latestCrashes : undefined} />
          <Metric label="GitHub 미연결" value={items ? displayNumber.format(items.filter(item => item.github_issue_number === null).length) : '—'} detail="같은 구간의 크래시" href={items && !opsError ? unlinkedCrashes : undefined} />
          <Metric label="마지막 Play 수집 성공" value={lastPlay ? io.relative(lastPlay) : '—'}
            detail={lastPlay ? io.date(lastPlay, { full: true }) + ' KST' : '수집 기록 없음'} href="#/collection" />
          <Metric label="Redis 발행 대기" value={health ? displayNumber.format(health.pending_events) : '—'}
            detail={health?.pending_events && health.oldest_pending_at ? '가장 오래된 대기 ' + io.relative(health.oldest_pending_at)
              : health ? 'Redis ' + { ready: '연결됨', unavailable: '연결 실패', unconfigured: '미설정' }[health.redis] : '연결 상태 미확인'} href="#/collection" />
        </div>
      </div>
      <CrashList items={items} navigable={opsError === null} />
      <TeamResources build={build} catalogUnavailable={catalogUnavailable} date={io.date} />
    </div>
  );
}

export function mountDashboard(container: Element, io: DashboardIO) {
  const root = createRoot(container);
  root.render(<Dashboard io={io} />);
  return () => root.unmount();
}
