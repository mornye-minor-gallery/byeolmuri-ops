import { useMemo } from "react";
import { api, loadSnapshot, saveSnapshot } from "../api.js";
import { Dashboard } from "../dashboard";
import { describe } from "../messages.js";
import { formatTime, formatWindow, relative } from "../ui.jsx";

export default function Overview({ authLost, title, subtitle }) {
  const io = useMemo(() => ({
    async loadOps() {
      const [health, observations] = await Promise.all([api.health(), api.observations()]);
      return { health, observations };
    },
    save: saveSnapshot,
    loadBuild: api.latestBuild,
    cached: loadSnapshot,
    authLost,
    describe,
    date: formatTime,
    relative,
    window: formatWindow,
  }), [authLost]);
  return <Dashboard io={io} title={title} subtitle={subtitle} />;
}
