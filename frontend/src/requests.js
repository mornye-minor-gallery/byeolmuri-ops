import { useEffect, useRef, useState } from "react";
import { describe } from "./messages.js";

export function useLoad(load, authLost) {
  const [result, setResult] = useState({});
  useEffect(() => {
    let active = true;
    load().then(
      data => { if (active) setResult({ data }); },
      error => { if (active && !authLost(error)) setResult({ error }); },
    );
    return () => { active = false; };
  }, [load, authLost]);
  return result;
}

export function useAction(authLost) {
  const running = useRef(false);
  const [busy, setBusy] = useState(null);
  const [status, setStatus] = useState(null);

  const report = (text, tone = "idle") => setStatus(text ? { text, tone } : null);
  async function run(name, message, action) {
    if (running.current) return;
    running.current = true;
    setBusy(name);
    report(message);
    try {
      await action(report);
    } catch (error) {
      if (!authLost(error)) report(describe(error), "bad");
    } finally {
      running.current = false;
      setBusy(null);
    }
  }
  return { busy, status, report, run };
}
