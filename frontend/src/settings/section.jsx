export function Section({ title, description, children }) {
  return <section className="panel">
    <header className="panel-head"><h2>{title}</h2></header>
    <div className="stack">{description && <p className="muted">{description}</p>}{children}</div>
  </section>;
}

export function Row({ label, children }) {
  return <div className="kv-row"><span>{label}</span><strong>{children}</strong></div>;
}
