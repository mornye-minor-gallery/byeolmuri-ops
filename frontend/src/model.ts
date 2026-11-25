export type Collection = {
  id: string;
  finished_at: number;
  window_start: string;
  window_end: string;
};

export type Incident = {
  issue: {
    play_id: string;
    error_type: string;
    cause: string | null;
    location: string | null;
    report_count: number;
    affected_users: number;
    version_code: number | null;
  };
  github_issue_number: number | null;
  analysis?: { state: string };
  publication?: { state: string; reason: string | null };
};

export type Observations = {
  run: Collection | null;
  incidents: Incident[] | null;
};

export type Health = {
  status: 'ok' | 'degraded';
  collection_enabled: boolean;
  last_play_success_at: number | null;
  play_collection_stale: boolean;
  pending_events: number;
  oldest_pending_at: number | null;
  publish_error: string | null;
  last_run: { state: string; error: string | null } | null;
  redis: 'ready' | 'unavailable' | 'unconfigured';
};

export type OpsData = { health: Health; observations: Observations };
export type Build = { release: string; created_at: string };
export type DashboardIO = {
  loadOps: () => Promise<OpsData>;
  save: (data: OpsData) => void;
  loadBuild: () => Promise<Build | null>;
  cached: () => (OpsData & { at: number }) | null;
  authLost: (error: unknown) => boolean;
  describe: (error: unknown) => string;
  date: (at: string | number, options?: { full: boolean }) => string;
  relative: (at: number) => string;
  window: (start: string, end: string) => string;
};
