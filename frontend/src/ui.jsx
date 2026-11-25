const ICONS = {
  overview: "M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z",
  crash: "M12 2 1 21h22L12 2zm0 4.5L19.5 19h-15L12 6.5zM11 10v4h2v-4h-2zm0 6v2h2v-2h-2z",
  collect: "M12 4V1L8 5l4 4V6c3.3 0 6 2.7 6 6a6 6 0 0 1-.7 2.8l1.5 1.5A8 8 0 0 0 20 12c0-4.4-3.6-8-8-8zm0 14c-3.3 0-6-2.7-6-6 0-1 .3-2 .7-2.8L5.2 7.7A8 8 0 0 0 4 12c0 4.4 3.6 8 8 8v3l4-4-4-4v3z",
  settings: "M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.3 7.3 0 0 0-1.7-1L15 3.3h-4l-.4 2.6c-.6.3-1.2.6-1.7 1l-2.5-1-2 3.5L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1c.5.4 1.1.7 1.7 1l.4 2.6h4l.4-2.6c.6-.3 1.2-.6 1.7-1l2.5 1 2-3.5-2.3-1.6zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z",
  external: "M14 3h7v7h-2V6.4l-9.3 9.3-1.4-1.4L17.6 5H14V3zM5 5h6v2H5v12h12v-6h2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
  chevron: "M9.3 6.7 10.7 5.3 17.4 12l-6.7 6.7-1.4-1.4 5.3-5.3z",
  close: "M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7l1.4-1.4 6.3 6.3 6.3-6.3z",
  refresh: "M17.7 6.3A8 8 0 1 0 19.9 13h-2.1a6 6 0 1 1-1.5-6.2L13 10h7V3l-2.3 3.3z",
  sun: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm0-5a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0V3a1 1 0 0 1 1-1zm0 16a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0v-2a1 1 0 0 1 1-1zM4.9 4.9a1 1 0 0 1 1.4 0l1.4 1.4a1 1 0 0 1-1.4 1.4L4.9 6.3a1 1 0 0 1 0-1.4zm11.4 11.4a1 1 0 0 1 1.4 0l1.4 1.4a1 1 0 1 1-1.4 1.4l-1.4-1.4a1 1 0 0 1 0-1.4zM2 12a1 1 0 0 1 1-1h2a1 1 0 1 1 0 2H3a1 1 0 0 1-1-1zm16 0a1 1 0 0 1 1-1h2a1 1 0 1 1 0 2h-2a1 1 0 0 1-1-1zM6.3 17.7a1 1 0 0 1 1.4 1.4l-1.4 1.4a1 1 0 0 1-1.4-1.4l1.4-1.4zM17.7 6.3a1 1 0 0 1 0-1.4l1.4-1.4a1 1 0 1 1 1.4 1.4l-1.4 1.4a1 1 0 0 1-1.4 0z",
  menu: "M3 6h18v2H3zm0 5h18v2H3zm0 5h18v2H3z",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
};

const absolute = new Intl.DateTimeFormat("ko-KR", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul",
});
const absoluteFull = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul",
});

// Accepts unix seconds or ISO strings.
export function toDate(value) {
  if (value === null || value === undefined || value === "") return null;
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatTime(value, { full = false } = {}) {
  const date = toDate(value);
  return date ? (full ? absoluteFull : absolute).format(date) : "—";
}

export function relative(value, now = Date.now()) {
  const date = toDate(value);
  if (!date) return "—";
  const seconds = Math.round((now - date.getTime()) / 1000);
  if (seconds < 0) return "방금";
  if (seconds < 60) return "방금 전";
  if (seconds < 3600) return Math.floor(seconds / 60) + "분 전";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "시간 전";
  return Math.floor(seconds / 86400) + "일 전";
}
export function formatWindow(start, end) {
  if (!start || !end) return "—";
  return formatTime(start) + " – " + formatTime(end) + " KST";
}

export const number = new Intl.NumberFormat("ko-KR");

export function Icon({ name, size = 18 }) {
  return <svg className="icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    <path d={ICONS[name]} fill="currentColor" />
  </svg>;
}

export function Badge({ children, tone = "idle" }) {
  return <span className={"badge badge-" + tone}><span className="dot" aria-hidden="true" />{children}</span>;
}

export function MockTag() {
  return <span className="source source-mock" title="미리보기용 합성 데이터">모의 데이터</span>;
}

export function Time({ value }) {
  const date = toDate(value);
  return date
    ? <time dateTime={date.toISOString()} title={formatTime(value, { full: true }) + " KST"}>{relative(value)}</time>
    : <span className="muted">—</span>;
}

export function Empty({ title, children, action }) {
  return <div className="empty"><p className="empty-title">{title}</p>{children && <p>{children}</p>}{action}</div>;
}

export function Loading({ shape = "block" }) {
  return <div className="loading-block" role="status" aria-label="불러오는 중"><div className={"skeleton " + shape + "-skel"} /></div>;
}

export function Status({ value }) {
  return <p className={"inline-status tone-" + (value?.tone || "idle")} role="status">{value?.text}</p>;
}
