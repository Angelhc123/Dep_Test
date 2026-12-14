import type { OsvVulnerability, ScanReport, ScanSummary } from "@depscan/core";

export type SavedScan = ScanReport & { id: string; private?: boolean; mine?: boolean };

export interface ScanListItem {
  id: string;
  createdAt: string;
  targetName: string;
  source: string;
  commit: string | null;
  risk: ScanSummary["risk"];
  private: boolean;
  summary: ScanSummary;
}

export interface ScanRequest {
  name?: string;
  files?: { path: string; content: string }[];
  github?: string;
  options?: { estimate?: boolean; enrichNvd?: boolean; includeDev?: boolean; remediation?: boolean };
}

export interface Health {
  status: string;
  version: string;
  db: boolean;
  nvdApiKey: boolean;
}

export interface Me {
  user: { id: string; email: string | null; name: string | null; avatarUrl: string | null } | null;
  isAdmin: boolean;
  providers: { google: boolean; github: boolean };
  linked: ("google" | "github")[];
  github: { connected: boolean; login: string | null; canReadPrivate: boolean };
}

export interface GithubRepo {
  fullName: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  language: string | null;
  updatedAt: string;
  htmlUrl: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      "X-Depscan-Client": "web",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `Error HTTP ${res.status}`, res.status);
  return data as T;
}

const enc = encodeURIComponent;

export type RangeKey = "1h" | "24h" | "7d" | "30d" | "1y";
type Hist = { label: string; n: number }[];
type TimeRow = Record<string, number | null> & { t: number };

/** Analítica persistente por rango (apps/api/src/analytics.ts, Analytics.query). */
export interface Analytics {
  range: RangeKey;
  from: number;
  to: number;
  stepMs: number;
  kAnonymity: number;
  http: {
    series: {
      t: number;
      requests: number;
      errors4xx: number;
      errors5xx: number;
      p50: number | null;
      p95: number | null;
      p99: number | null;
      rssMb: number | null;
      cpuPct: number | null;
      cacheHitRate: number | null;
    }[];
    byRoute: { route: string; count: number }[];
    byStatus: Record<string, number>;
    heatmap: number[][];
    requestsToday: number;
    requestsPerMinute: number;
    p99: number;
    errorRate5xx: number;
    slowestRoute: string | null;
    responses429: number;
  };
  scans: {
    byOrigin: { keys: string[]; series: TimeRow[] };
    durationHistogram: Hist;
    stages: { stage: string; avgMs: number }[];
    byEcosystem: { ecosystem: string; deps: number }[];
    sizeHistogram: Hist;
    total: number;
    today: number;
    week: number;
    month: number;
    failedPct: number;
    avgDurationMs: number;
    p95DurationMs: number;
    topEcosystem: string | null;
    avgDependencies: number;
  };
  vulns: {
    severitySeries: TimeRow[];
    flagsSeries: { t: number; kev: number; malware: number; exploits: number }[];
    topPackages: { key: string; projects: number }[];
    topVulns: { key: string; projects: number }[];
    cvssHistogram: Hist;
    epssScatter: { cvss: number; epss: number; kev: boolean }[];
    ageHistogram: Hist;
    unique: number;
    critical: number;
    high: number;
    kev: number;
    malware: number;
    withExploit: number;
    avgEpss: number | null;
    avgCvss: number | null;
    mostFrequentVuln: string | null;
    mostVulnerablePackage: string | null;
  };
  remediation: {
    fix: Record<string, number>;
    bumps: { major: number; minor: number };
    beforeAfter: { improved: number; same: number; worse: number; redToGreen: number };
    withSafeVersionPct: number;
    noFixPct: number;
    majorPct: number;
    quickFixes: number;
  };
  health: { alertsByKind: Record<string, number>; eol: { product: string; n: number }[] };
  /** Conteos anónimos de la extensión de VS Code (solo con su telemetría activada). */
  extension?: { scans: number; quickFixes: number; fixAll: number };
  sources: {
    names: string[];
    list: {
      source: string;
      calls: number;
      errors: number;
      rateLimited: number;
      avgMs: number | null;
      hitRate: number | null;
      lastCall: number | null;
      status: string;
    }[];
    latency: TimeRow[];
    errors: TimeRow[];
    hitRate: TimeRow[];
    savedRequests: number;
  };
  users: {
    active: { t: number; users: number }[];
    cohorts: { week: string; size: number; retention: number[] | null }[];
    features: { event: string; n: number }[];
    githubLinkedPct: number;
    active24h: number;
    active7d: number;
    newThisWeek: number;
  };
  cache: { bytes: number; bySource: { source: string; entries: number }[] };
  infra: {
    commit: string | null;
    dbBytes: number;
    dbTables: string[];
    dbGrowth: Record<string, string | number>[];
  };
}

/** Telemetría del servidor (GET /api/metrics). Ver apps/api/src/telemetry.ts. */
export interface Metrics {
  analytics: Analytics;
  version: string;
  startedAt: string;
  uptimeSeconds: number;
  memoryMb: number;
  http: {
    requests: number;
    byStatus: Record<string, number>;
    errorRate: number;
    latencyMs: { p50: number; p95: number; p99: number };
    routes: { route: string; count: number; errors: number; p95Ms: number }[];
  };
  scans: {
    total: number;
    failed: number;
    bySource: Record<string, number>;
    byRisk: Record<string, number>;
    dependencies: number;
    vulnerableDependencies: number;
    durationMs: { p50: number; p95: number };
  };
  cache: { hits: number; misses: number; writes: number; hitRate: number; entries: number };
  sessions: { active: number; loggedIn: number; users: number };
  history: { scansStored: number };
  series: {
    t: string;
    requests: number;
    errors5xx: number;
    scans: number;
    p95Ms: number;
    cacheHitRate: number | null;
  }[];
}

export interface ConsentState {
  policyVersion: string;
  consents: { kind: "analytics"; granted: boolean | null; updatedAt: string | null }[];
}

export const api = {
  health: () => request<Health>("/api/health"),
  metrics: (range: RangeKey = "24h") => request<Metrics>(`/api/metrics?range=${range}`),
  /** Evento de uso (el servidor lo descarta si no hay consentimiento). Nunca falla. */
  track: (event: string) =>
    request<void>("/api/events", { method: "POST", body: JSON.stringify({ event }) }).catch(() => undefined),
  me: () => request<Me>("/api/auth/me"),
  logout: () => request<void>("/api/auth/logout", { method: "POST" }),
  disconnectGithub: () => request<void>("/api/auth/github", { method: "DELETE" }),
  loginUrl: (provider: "google" | "github", returnTo = "/#/") =>
    `/api/auth/${provider}/login?returnTo=${enc(returnTo)}`,
  githubRepos: (page = 1) =>
    request<{ repos: GithubRepo[]; hasMore: boolean }>(`/api/github/repos?page=${page}`),
  createScan: (body: ScanRequest) =>
    request<SavedScan>("/api/scans", { method: "POST", body: JSON.stringify(body) }),
  listScans: (limit = 50, offset = 0) =>
    request<{ items: ScanListItem[]; total: number }>(`/api/scans?limit=${limit}&offset=${offset}`),
  getScan: (id: string) => request<SavedScan>(`/api/scans/${enc(id)}`),
  deleteScan: (id: string) => request<void>(`/api/scans/${enc(id)}`, { method: "DELETE" }),
  getVuln: (id: string) => request<OsvVulnerability>(`/api/vulns/${enc(id)}`),
  reportHtmlUrl: (id: string, download = false) =>
    `/api/scans/${enc(id)}/report.html${download ? "?download=1" : ""}`,
  reportPdfUrl: (id: string) => `/api/scans/${enc(id)}/report.pdf`,
  exportUrl: (id: string, format: "sarif" | "cyclonedx" | "spdx" | "openvex") =>
    `/api/scans/${enc(id)}/export/${format}`,
  // Privacidad (Ley 29733): derechos de acceso, cancelación y consentimiento.
  exportMyDataUrl: "/api/me/export",
  deleteAccount: () => request<void>("/api/me", { method: "DELETE" }),
  consent: () => request<ConsentState>("/api/me/consent"),
  setConsent: (granted: boolean) =>
    request<void>("/api/me/consent", { method: "PUT", body: JSON.stringify({ kind: "analytics", granted }) }),
};
