import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ScanReport } from "@depscan/core";
import type { Telemetry } from "./telemetry.js";

/**
 * Telemetría persistente (docs/planificacion/PLAN_AMPLIACION.md §13). Guarda en SQLite lo que
 * `Telemetry` mide en memoria, para que sobreviva a los reinicios y alimente los
 * gráficos de la página Estado por rango (1 h … 1 año).
 *
 * Reglas de privacidad (§13.2), comprobadas en apps/api/test/telemetria.test.ts:
 * - Solo agregados: ninguna consulta devuelve correos, nombres ni IDs de usuario.
 * - Umbral k = 5: los rankings de paquetes y CVE y las cohortes de menos de 5 se ocultan.
 * - Seudónimos con HMAC: los proyectos (target_hash) y los usuarios (actor) no se pueden revertir.
 * - feature_events solo recibe filas de usuarios que dieron su consentimiento.
 * - Conservación limitada y compactación (minuto → hora → día).
 */

export const K_ANONYMITY = 5;

export const RANGES = {
  "1h": { ms: 3_600_000, step: 60_000 },
  "24h": { ms: 86_400_000, step: 900_000 },
  "7d": { ms: 7 * 86_400_000, step: 3_600_000 },
  "30d": { ms: 30 * 86_400_000, step: 6 * 3_600_000 },
  "1y": { ms: 365 * 86_400_000, step: 86_400_000 },
} as const;
export type RangeKey = keyof typeof RANGES;

/** Plazos de conservación de la telemetría. */
export const TELEMETRY_RETENTION = {
  minuteDays: 7,
  hourDays: 90,
  dayDays: 365,
  scanEventsDays: 365,
  featureEventsDays: 90,
} as const;

/** Eventos de uso permitidos (lista cerrada: nunca texto libre del cliente). */
export const FEATURE_EVENTS = [
  "scan_created",
  "report_pdf",
  "report_html",
  "report_html_download",
  "scan_deleted",
  "compare",
  "open_vulnerability",
  "open_remediation",
  "github_repos",
  "export_my_data",
  "export_sarif",
  "export_cyclonedx",
  "export_spdx",
  "export_openvex",
] as const;
export type FeatureEvent = (typeof FEATURE_EVENTS)[number];

/**
 * Eventos de la extensión de VS Code (lista cerrada). Llegan agregados y sin identificar a nadie:
 * la extensión solo los envía con la telemetría de VS Code activada (vscode.env.isTelemetryEnabled).
 */
export const EXTENSION_EVENTS = ["scan", "quick_fix", "fix_all"] as const;
export type ExtensionEvent = (typeof EXTENSION_EVENTS)[number];

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** Etapas de scanProject según el porcentaje de onProgress (packages/core/src/scan.ts). */
export const STAGES: [number, string][] = [
  [5, "Leer y resolver versiones"],
  [20, "Consultar OSV"],
  [45, "Detalle de vulnerabilidades"],
  [65, "Enriquecer con NVD"],
  [70, "Priorizar (KEV, EPSS, exploits)"],
  [75, "Analizar"],
  [85, "Calcular soluciones"],
  [92, "Revisar estado en el registro"],
];

type Row = Record<string, string | number | null>;
const num = (v: unknown) => Number(v ?? 0);
const json = <T>(v: unknown, fallback: T): T => {
  try {
    return v ? (JSON.parse(String(v)) as T) : fallback;
  } catch {
    return fallback;
  }
};
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addTo = (acc: Record<string, number>, src: Record<string, number>) => {
  for (const [k, v] of Object.entries(src)) acc[k] = (acc[k] ?? 0) + v;
};

/** Histograma con límites fijos: devuelve { label, n } por intervalo. */
function histogram(values: number[], edges: number[], fmt: (a: number, b?: number) => string) {
  const bins = edges.map((e, i) => ({ label: fmt(e, edges[i + 1]), n: 0 }));
  for (const v of values) {
    let i = edges.length - 1;
    while (i > 0 && v < edges[i]!) i--;
    bins[i]!.n++;
  }
  return bins;
}

export interface ScanEventInput {
  id: string;
  report: ScanReport;
  client: string;
  /** Proyecto (dueño + nombre): se guarda solo como HMAC. */
  targetKey: string;
  /** Escaneo de un repositorio privado: no alimenta los rankings de paquetes. */
  isPrivate: boolean;
  /** Duración de cada etapa en ms. */
  stages: Record<string, number>;
}

export class Analytics {
  /** Último minuto ya guardado (epoch en minutos). */
  private flushedMinute = 0;
  private lastCpu = process.cpuUsage();
  private lastCpuAt = Date.now();

  constructor(
    private readonly db: DatabaseSync,
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {
    const last = this.db.prepare("SELECT MAX(t) AS t FROM metrics_minute").get() as { t: number | null };
    this.flushedMinute = last.t ? Math.floor(last.t / 60_000) : 0;
  }

  /** Seudónimo irreversible (HMAC-SHA256 con el secreto del servidor). */
  pseudonym(value: string): string {
    return createHmac("sha256", this.secret).update(value).digest("hex").slice(0, 32);
  }

  // ---------- Escritura ----------

  /** Vuelca a SQLite los minutos cerrados de la telemetría en memoria (una transacción). */
  flush(telemetry: Telemetry): number {
    const minutes = telemetry.closedMinutes(this.flushedMinute);
    if (!minutes.length) return 0;
    const cpu = process.cpuUsage(this.lastCpu);
    const elapsed = Math.max(1, this.now() - this.lastCpuAt);
    this.lastCpu = process.cpuUsage();
    this.lastCpuAt = this.now();
    const cpuPct = round((100 * (cpu.user + cpu.system)) / 1000 / elapsed);
    const rss = round(process.memoryUsage().rss / 1024 / 1024);
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO metrics_minute (t, requests, errors_4xx, errors_5xx, p50, p95, p99, scans,
         cache_hits, cache_misses, rss_mb, cpu_pct, by_route_json, by_status_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertSource = this.db.prepare(
      `INSERT OR REPLACE INTO source_calls (t, source, calls, errors, rate_limited, total_ms, max_ms, cache_hits, cache_misses)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.exec("BEGIN");
    try {
      for (const m of minutes) {
        insert.run(
          m.t,
          m.requests,
          m.errors4xx,
          m.errors5xx,
          m.p50,
          m.p95,
          m.p99,
          m.scans,
          m.cacheHits,
          m.cacheMisses,
          rss,
          cpuPct,
          JSON.stringify(m.byRoute),
          JSON.stringify(m.byStatus),
        );
        for (const [source, s] of Object.entries(m.sources)) {
          insertSource.run(
            m.t,
            source,
            s.calls,
            s.errors,
            s.rateLimited,
            s.totalMs,
            s.maxMs,
            s.cacheHits,
            s.cacheMisses,
          );
        }
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    this.flushedMinute = Math.floor(minutes.at(-1)!.t / 60_000);
    return minutes.length;
  }

  /** Guarda el resumen de un escaneo y sus hallazgos (sin nombres de proyecto ni dueños). */
  recordScan(e: ScanEventInput): void {
    const r = e.report;
    const at = this.now();
    const ecosystems: Record<string, number> = {};
    for (const d of r.dependencies) ecosystems[d.ecosystem] = (ecosystems[d.ecosystem] ?? 0) + 1;
    const fix: Record<string, number> = { upgrade: 0, "no-fix": 0, unknown: 0 };
    let major = 0;
    let minor = 0;
    for (const f of r.findings) {
      const status = f.remediation?.status ?? (f.minSafeVersion ? "upgrade" : "unknown");
      fix[status] = (fix[status] ?? 0) + 1;
      const rec = f.remediation?.recommended ?? f.minSafeVersion;
      if (!rec) continue;
      const breaking = f.remediation
        ? f.remediation.options.find((o) => o.version === rec)?.breaking
        : f.majorBump;
      if (breaking) major++;
      else minor++;
    }
    const vulns = r.findings.flatMap((f) => f.vulnerabilities.map((v) => ({ f, v })));
    const flag = (v: object, k: string) => Boolean((v as Record<string, unknown>)[k]);
    const kev = vulns.filter(({ v }) => flag(v, "kev")).length;
    const malware = vulns.filter(({ v }) => flag(v, "malicious")).length;
    const exploits = vulns.filter(
      ({ v }) => ((v as { exploits?: unknown[] }).exploits ?? []).length > 0,
    ).length;
    const alerts = (r as { alerts?: { kind: string; product?: { name: string } }[] }).alerts ?? [];
    const targetHash = this.pseudonym(e.targetKey);

    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT INTO scan_events (id, at, client, source, failed, ecosystems_json, deps_total, deps_direct,
             deps_vulnerable, duration_ms, stages_json, risk, by_severity_json, fix_json, major_bumps, minor_bumps,
             kev, malware, exploits, alerts, target_hash)
           VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          e.id,
          at,
          e.client,
          r.target.source,
          JSON.stringify(ecosystems),
          r.summary.dependencies,
          r.summary.direct,
          r.summary.vulnerableDependencies,
          r.durationMs,
          JSON.stringify(e.stages),
          r.summary.risk,
          JSON.stringify(r.summary.bySeverity),
          JSON.stringify(fix),
          major,
          minor,
          kev,
          malware,
          exploits,
          alerts.length,
          targetHash,
        );
      if (!e.isPrivate) {
        const ins = this.db.prepare(
          `INSERT OR IGNORE INTO finding_stats (day, target_hash, ecosystem, package, vuln_id, severity, cvss, epss,
             kev, malware, exploit, published) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const { f, v } of vulns) {
          const extra = v as typeof v & { epss?: { score: number }; exploits?: unknown[] };
          ins.run(
            dayOf(at),
            targetHash,
            f.dependency.ecosystem,
            f.dependency.name,
            v.id,
            v.severity,
            v.cvss ?? null,
            extra.epss?.score ?? null,
            flag(v, "kev") ? 1 : 0,
            flag(v, "malicious") ? 1 : 0,
            (extra.exploits ?? []).length ? 1 : 0,
            v.published ?? null,
          );
        }
      }
      const insAlert = this.db.prepare(
        `INSERT INTO alert_stats (day, kind, product, count) VALUES (?, ?, ?, 1)
         ON CONFLICT(day, kind, product) DO UPDATE SET count = count + 1`,
      );
      for (const a of alerts) insAlert.run(dayOf(at), a.kind, a.product?.name ?? "");
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  recordScanFailure(id: string, client: string, source: string): void {
    this.db
      .prepare("INSERT INTO scan_events (id, at, client, source, failed) VALUES (?, ?, ?, ?, 1)")
      .run(id, this.now(), client, source);
  }

  /** Conteos de la extensión de VS Code: se suman por día, sin actor. */
  recordExtension(counts: Partial<Record<ExtensionEvent, number>>): void {
    const ins = this.db.prepare(
      `INSERT INTO extension_events (day, event, count) VALUES (?, ?, ?)
       ON CONFLICT(day, event) DO UPDATE SET count = count + excluded.count`,
    );
    const day = dayOf(this.now());
    for (const e of EXTENSION_EVENTS) {
      const n = counts[e];
      if (n && n > 0) ins.run(day, e, Math.floor(n));
    }
  }

  /** Evento de uso. Solo se llama si el usuario dio su consentimiento (lo comprueba la ruta). */
  recordFeature(userId: string, event: FeatureEvent, client: string): void {
    this.db
      .prepare("INSERT INTO feature_events (at, actor, event, client) VALUES (?, ?, ?, ?)")
      .run(this.now(), this.pseudonym(`user:${userId}`), event, client);
  }

  /** Compactación (minuto → hora → día), purga y foto diaria del tamaño de la BD. */
  maintenance(): void {
    const now = this.now();
    const compact = (from: string, to: string, olderThan: number, bucket: number) => {
      const rows = this.db.prepare(`SELECT * FROM ${from} WHERE t < ? ORDER BY t`).all(olderThan) as Row[];
      if (!rows.length) return;
      const groups = new Map<number, Row[]>();
      for (const r of rows) {
        const k = Math.floor(num(r.t) / bucket) * bucket;
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
      const ins = this.db.prepare(
        `INSERT OR REPLACE INTO ${to} (t, requests, errors_4xx, errors_5xx, p50, p95, p99, scans, cache_hits,
           cache_misses, rss_mb, cpu_pct, by_route_json, by_status_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const [t, g] of groups) {
        const m = mergeMetrics(g);
        ins.run(
          t,
          m.requests,
          m.e4,
          m.e5,
          m.p50,
          m.p95,
          m.p99,
          m.scans,
          m.hits,
          m.misses,
          m.rss,
          m.cpu,
          JSON.stringify(m.routes),
          JSON.stringify(m.status),
        );
      }
      this.db.prepare(`DELETE FROM ${from} WHERE t < ?`).run(olderThan);
    };
    const r = TELEMETRY_RETENTION;
    this.db.exec("BEGIN");
    try {
      compact("metrics_minute", "metrics_hour", now - r.minuteDays * DAY, HOUR);
      compact("metrics_hour", "metrics_day", now - r.hourDays * DAY, DAY);
      this.db.prepare("DELETE FROM metrics_day WHERE t < ?").run(now - r.dayDays * DAY);
      // source_calls se compacta por hora en la misma tabla.
      const oldSources = this.db
        .prepare(
          `SELECT (t / ${HOUR}) * ${HOUR} AS h, source, SUM(calls) c, SUM(errors) e, SUM(rate_limited) rl,
             SUM(total_ms) tm, MAX(max_ms) mm, SUM(cache_hits) ch, SUM(cache_misses) cm
           FROM source_calls WHERE t < ? AND t % ${HOUR} != 0 GROUP BY h, source`,
        )
        .all(now - r.minuteDays * DAY) as Row[];
      this.db
        .prepare(`DELETE FROM source_calls WHERE t < ? AND t % ${HOUR} != 0`)
        .run(now - r.minuteDays * DAY);
      const insSrc = this.db.prepare(
        `INSERT INTO source_calls (t, source, calls, errors, rate_limited, total_ms, max_ms, cache_hits, cache_misses)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(t, source) DO UPDATE SET calls = calls + excluded.calls, errors = errors + excluded.errors,
           rate_limited = rate_limited + excluded.rate_limited, total_ms = total_ms + excluded.total_ms,
           max_ms = MAX(max_ms, excluded.max_ms), cache_hits = cache_hits + excluded.cache_hits,
           cache_misses = cache_misses + excluded.cache_misses`,
      );
      for (const s of oldSources)
        insSrc.run(
          num(s.h),
          String(s.source),
          num(s.c),
          num(s.e),
          num(s.rl),
          num(s.tm),
          num(s.mm),
          num(s.ch),
          num(s.cm),
        );
      this.db.prepare("DELETE FROM source_calls WHERE t < ?").run(now - r.hourDays * DAY);
      this.db.prepare("DELETE FROM scan_events WHERE at < ?").run(now - r.scanEventsDays * DAY);
      this.db.prepare("DELETE FROM finding_stats WHERE day < ?").run(dayOf(now - r.scanEventsDays * DAY));
      this.db.prepare("DELETE FROM alert_stats WHERE day < ?").run(dayOf(now - r.scanEventsDays * DAY));
      this.db.prepare("DELETE FROM feature_events WHERE at < ?").run(now - r.featureEventsDays * DAY);
      this.db.prepare("DELETE FROM extension_events WHERE day < ?").run(dayOf(now - r.scanEventsDays * DAY));
      this.db.prepare("DELETE FROM db_stats_daily WHERE day < ?").run(dayOf(now - r.dayDays * DAY));
      this.snapshotDbSize(dayOf(now));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private snapshotDbSize(day: string): void {
    const tables = (
      this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Row[]
    ).map((r) => String(r.name));
    const ins = this.db.prepare(
      "INSERT OR REPLACE INTO db_stats_daily (day, tbl, rows, bytes) VALUES (?, ?, ?, ?)",
    );
    for (const t of tables) {
      const n = (this.db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n;
      ins.run(day, t, n, null);
    }
    const pages = this.db.prepare("PRAGMA page_count").get() as { page_count: number };
    const size = this.db.prepare("PRAGMA page_size").get() as { page_size: number };
    ins.run(day, "(total)", 0, pages.page_count * size.page_size);
  }

  // ---------- Lectura ----------

  /** Todos los datos de los gráficos e indicadores de la página Estado para un rango. */
  query(range: RangeKey) {
    const now = this.now();
    const { ms, step } = RANGES[range];
    const from = now - ms;
    const bucketOf = (t: number) => Math.floor(t / step) * step;
    const axis: number[] = [];
    for (let t = bucketOf(from) + step; t <= bucketOf(now); t += step) axis.push(t);

    // --- Tráfico HTTP e infraestructura ---
    const metricRows = ["metrics_minute", "metrics_hour", "metrics_day"].flatMap(
      (tbl) => this.db.prepare(`SELECT * FROM ${tbl} WHERE t >= ? ORDER BY t`).all(from) as Row[],
    );
    const byBucket = new Map<number, Row[]>();
    for (const r of metricRows) {
      const k = bucketOf(num(r.t));
      byBucket.set(k, [...(byBucket.get(k) ?? []), r]);
    }
    const httpSeries = axis.map((t) => {
      const g = byBucket.get(t);
      const m = g ? mergeMetrics(g) : null;
      return {
        t,
        requests: m?.requests ?? 0,
        errors4xx: m?.e4 ?? 0,
        errors5xx: m?.e5 ?? 0,
        p50: m?.p50 ?? null,
        p95: m?.p95 ?? null,
        p99: m?.p99 ?? null,
        rssMb: m?.rss ?? null,
        cpuPct: m?.cpu ?? null,
        cacheHitRate: m && m.hits + m.misses ? round((100 * m.hits) / (m.hits + m.misses)) : null,
      };
    });
    const all = metricRows.length ? mergeMetrics(metricRows) : null;
    const heatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    for (const r of metricRows) {
      const d = new Date(num(r.t));
      heatmap[d.getUTCDay()]![d.getUTCHours()]! += num(r.requests);
    }
    const byRoute = Object.entries(all?.routes ?? {})
      .map(([route, count]) => ({ route, count }))
      .sort((a, b) => b.count - a.count);
    const status = { ...(all?.status ?? {}) };
    const responses429 = status["429"] ?? 0;
    delete status["429"];

    // --- Escaneos ---
    const scans = this.db.prepare("SELECT * FROM scan_events WHERE at >= ? ORDER BY at").all(from) as Row[];
    const ok = scans.filter((s) => !num(s.failed));
    const originOf = (s: Row) => `${s.client} · ${s.source}`;
    const origins = [...new Set(ok.map(originOf))].sort();
    const scansByOrigin = axis.map((t) => {
      const row: Record<string, number> = { t };
      for (const o of origins) row[o] = 0;
      return row;
    });
    const axisIndex = new Map(axis.map((t, i) => [t, i]));
    for (const s of ok) {
      const i = axisIndex.get(bucketOf(num(s.at)));
      if (i !== undefined) scansByOrigin[i]![originOf(s)]!++;
    }
    const sevKeys = ["critical", "high", "medium", "low", "unknown"];
    const severitySeries = axis.map(
      (t) => ({ t, ...Object.fromEntries(sevKeys.map((k) => [k, 0])) }) as Record<string, number>,
    );
    const flagsSeries = axis.map((t) => ({ t, kev: 0, malware: 0, exploits: 0 }));
    const ecosystems: Record<string, number> = {};
    const stageTotals: Record<string, { ms: number; n: number }> = {};
    const fix: Record<string, number> = { upgrade: 0, "no-fix": 0, unknown: 0 };
    let major = 0;
    let minor = 0;
    for (const s of ok) {
      const i = axisIndex.get(bucketOf(num(s.at)));
      if (i !== undefined) {
        const bySev = json<Record<string, number>>(s.by_severity_json, {});
        for (const k of sevKeys) severitySeries[i]![k]! += bySev[k] ?? 0;
        flagsSeries[i]!.kev += num(s.kev);
        flagsSeries[i]!.malware += num(s.malware);
        flagsSeries[i]!.exploits += num(s.exploits);
      }
      addTo(ecosystems, json(s.ecosystems_json, {}));
      for (const [stage, v] of Object.entries(json<Record<string, number>>(s.stages_json, {}))) {
        stageTotals[stage] = { ms: (stageTotals[stage]?.ms ?? 0) + v, n: (stageTotals[stage]?.n ?? 0) + 1 };
      }
      addTo(fix, json(s.fix_json, {}));
      major += num(s.major_bumps);
      minor += num(s.minor_bumps);
    }
    const durations = ok.map((s) => num(s.duration_ms));
    const sortedDur = [...durations].sort((a, b) => a - b);
    const pct = (arr: number[], p: number) =>
      arr.length ? arr[Math.min(arr.length - 1, Math.ceil((p / 100) * arr.length) - 1)]! : 0;
    // Antes / después: primer y último semáforo de cada proyecto escaneado 2+ veces en el rango.
    const byTarget = new Map<string, Row[]>();
    for (const s of ok)
      if (s.target_hash)
        byTarget.set(String(s.target_hash), [...(byTarget.get(String(s.target_hash)) ?? []), s]);
    const riskRank: Record<string, number> = { green: 0, yellow: 1, red: 2 };
    const beforeAfter = { improved: 0, same: 0, worse: 0, redToGreen: 0 };
    for (const list of byTarget.values()) {
      if (list.length < 2) continue;
      const a = riskRank[String(list[0]!.risk)] ?? 0;
      const b = riskRank[String(list.at(-1)!.risk)] ?? 0;
      if (b < a) beforeAfter.improved++;
      else if (b > a) beforeAfter.worse++;
      else beforeAfter.same++;
      if (a === 2 && b === 0) beforeAfter.redToGreen++;
    }

    // --- Vulnerabilidades (rankings con umbral k) ---
    const fromDay = dayOf(from);
    const top = (col: "package" | "vuln_id") =>
      (
        this.db
          .prepare(
            `SELECT ${col === "package" ? "ecosystem || ':' || package" : "vuln_id"} AS k,
               COUNT(DISTINCT target_hash) AS projects
             FROM finding_stats WHERE day >= ? GROUP BY k HAVING projects >= ? ORDER BY projects DESC, k LIMIT 10`,
          )
          .all(fromDay, K_ANONYMITY) as Row[]
      ).map((r) => ({ key: String(r.k), projects: num(r.projects) }));
    const findings = this.db
      .prepare(
        "SELECT vuln_id, severity, cvss, epss, kev, malware, exploit, published, day FROM finding_stats WHERE day >= ?",
      )
      .all(fromDay) as Row[];
    const uniqueVulns = new Map<string, Row>();
    for (const f of findings) uniqueVulns.set(String(f.vuln_id), f);
    const uv = [...uniqueVulns.values()];
    const cvssValues = uv.filter((f) => f.cvss !== null).map((f) => num(f.cvss));
    const ageDays = findings
      .filter((f) => f.published)
      .map((f) => (Date.parse(String(f.day)) - Date.parse(String(f.published))) / DAY)
      .filter((d) => Number.isFinite(d) && d >= 0);
    const epssScatter = uv
      .filter((f) => f.epss !== null && f.cvss !== null)
      .slice(0, 500)
      .map((f) => ({ cvss: num(f.cvss), epss: round(100 * num(f.epss), 2), kev: Boolean(num(f.kev)) }));
    const vulnCount = (k: string) => uv.filter((f) => f.severity === k).length;
    const sevByVuln = (pred: (f: Row) => boolean) => uv.filter(pred).length;
    const freqVuln = top("vuln_id")[0]?.key ?? null;
    const freqPkg = top("package")[0]?.key ?? null;

    // --- Extensión de VS Code (conteos anónimos) ---
    const extension: Record<ExtensionEvent, number> = { scan: 0, quick_fix: 0, fix_all: 0 };
    for (const r of this.db
      .prepare("SELECT event, SUM(count) AS n FROM extension_events WHERE day >= ? GROUP BY event")
      .all(fromDay) as Row[])
      if (String(r.event) in extension) extension[String(r.event) as ExtensionEvent] = num(r.n);

    // --- Salud ---
    const alerts = this.db
      .prepare("SELECT kind, product, SUM(count) AS n FROM alert_stats WHERE day >= ? GROUP BY kind, product")
      .all(fromDay) as Row[];
    const alertsByKind: Record<string, number> = {};
    for (const a of alerts) alertsByKind[String(a.kind)] = (alertsByKind[String(a.kind)] ?? 0) + num(a.n);
    const eol = alerts
      .filter((a) => a.kind === "eol" && a.product)
      .map((a) => ({ product: String(a.product), n: num(a.n) }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 10);

    // --- Fuentes externas ---
    const srcRows = this.db.prepare("SELECT * FROM source_calls WHERE t >= ? ORDER BY t").all(from) as Row[];
    const sourceNames = [...new Set(srcRows.map((r) => String(r.source)))].sort();
    const perSource = (metric: (rows: Row[]) => number | null) =>
      axis.map((t) => {
        const row: Record<string, number | null> = { t };
        for (const s of sourceNames) {
          const g = srcRows.filter((r) => r.source === s && bucketOf(num(r.t)) === t);
          row[s] = g.length ? metric(g) : null;
        }
        return row;
      });
    const sum = (g: Row[], k: string) => g.reduce((a, r) => a + num(r[k]), 0);
    const lastAll = this.db
      .prepare("SELECT source, MAX(t) AS t FROM source_calls WHERE calls > 0 GROUP BY source")
      .all() as Row[];
    const sources = sourceNames.map((s) => {
      const g = srcRows.filter((r) => r.source === s);
      const calls = sum(g, "calls");
      const errors = sum(g, "errors");
      const lookups = sum(g, "cache_hits") + sum(g, "cache_misses");
      return {
        source: s,
        calls,
        errors,
        rateLimited: sum(g, "rate_limited"),
        avgMs: calls ? round(sum(g, "total_ms") / calls) : null,
        hitRate: lookups ? round((100 * sum(g, "cache_hits")) / lookups) : null,
        lastCall: lastAll.find((r) => r.source === s)?.t ?? null,
        status: !calls ? "sin llamadas" : errors === calls ? "caída" : errors ? "con errores" : "ok",
      };
    });

    // --- Usuarios (agregado; solo quienes aceptaron las estadísticas de uso) ---
    const events = this.db
      .prepare("SELECT at, actor, event FROM feature_events WHERE at >= ?")
      .all(from) as Row[];
    const dau = axis.map((t) => ({
      t,
      users: new Set(events.filter((e) => bucketOf(num(e.at)) === t).map((e) => e.actor)).size,
    }));
    const features: Record<string, number> = {};
    for (const e of events) features[String(e.event)] = (features[String(e.event)] ?? 0) + 1;
    const allEvents = this.db.prepare("SELECT at, actor FROM feature_events").all() as Row[];
    const week = (t: number) => Math.floor(t / (7 * DAY));
    const firstWeek = new Map<string, number>();
    const activeWeeks = new Map<string, Set<number>>();
    for (const e of allEvents) {
      const a = String(e.actor);
      const w = week(num(e.at));
      firstWeek.set(a, Math.min(firstWeek.get(a) ?? w, w));
      activeWeeks.set(a, (activeWeeks.get(a) ?? new Set()).add(w));
    }
    const cohortMap = new Map<number, string[]>();
    for (const [a, w] of firstWeek) cohortMap.set(w, [...(cohortMap.get(w) ?? []), a]);
    const cohorts = [...cohortMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .slice(-8)
      .map(([w, actors]) => ({
        week: new Date(w * 7 * DAY).toISOString().slice(0, 10),
        size: actors.length,
        // Cohortes de menos de k usuarios se ocultan (k-anonimato).
        retention:
          actors.length < K_ANONYMITY
            ? null
            : Array.from({ length: 8 }, (_, i) =>
                round((100 * actors.filter((a) => activeWeeks.get(a)!.has(w + i)).length) / actors.length),
              ),
      }));
    const actorsSince = (t: number) =>
      new Set(allEvents.filter((e) => num(e.at) >= t).map((e) => e.actor)).size;

    // --- Base de datos ---
    const dbRows = this.db
      .prepare("SELECT day, tbl, rows, bytes FROM db_stats_daily WHERE day >= ? ORDER BY day")
      .all(fromDay) as Row[];
    const dbTables = [...new Set(dbRows.filter((r) => r.tbl !== "(total)").map((r) => String(r.tbl)))].sort();
    const dbGrowth = [...new Set(dbRows.map((r) => String(r.day)))].map((day) => {
      const row: Record<string, number | string> = { day };
      for (const t of dbTables) row[t] = num(dbRows.find((r) => r.day === day && r.tbl === t)?.rows);
      return row;
    });
    const pages = this.db.prepare("PRAGMA page_count").get() as { page_count: number };
    const size = this.db.prepare("PRAGMA page_size").get() as { page_size: number };
    const cacheRows = this.db
      .prepare(
        `SELECT substr(key, 1, instr(key, ':') - 1) AS src, COUNT(*) AS n, SUM(LENGTH(value)) AS bytes
         FROM cache WHERE expires_at > ? GROUP BY src ORDER BY n DESC`,
      )
      .all(now) as Row[];
    const usersTotal = (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
    const githubUsers = (
      this.db
        .prepare("SELECT COUNT(DISTINCT user_id) AS n FROM identities WHERE provider = 'github'")
        .get() as {
        n: number;
      }
    ).n;

    const lastHour = metricRows.filter((r) => num(r.t) >= now - HOUR);
    const today = metricRows.filter((r) => num(r.t) >= now - DAY);
    const sumReq = (rows: Row[]) => rows.reduce((a, r) => a + num(r.requests), 0);

    return {
      range,
      from,
      to: now,
      stepMs: step,
      kAnonymity: K_ANONYMITY,
      http: {
        series: httpSeries,
        byRoute,
        byStatus: status,
        heatmap,
        requestsToday: sumReq(today),
        requestsPerMinute: round(sumReq(lastHour) / 60),
        p99: all?.p99 ?? 0,
        errorRate5xx: all && all.requests ? round((100 * all.e5) / all.requests, 2) : 0,
        slowestRoute: slowestRoute(metricRows),
        responses429,
      },
      scans: {
        byOrigin: { keys: origins, series: scansByOrigin },
        durationHistogram: histogram(durations, [0, 1000, 2000, 5000, 10_000, 30_000, 60_000], (a, b) =>
          b === undefined ? `≥ ${a / 1000} s` : `${a / 1000}–${b / 1000} s`,
        ),
        stages: STAGES.map(([, name]) => ({
          stage: name,
          avgMs: stageTotals[name] ? round(stageTotals[name]!.ms / stageTotals[name]!.n) : 0,
        })),
        byEcosystem: Object.entries(ecosystems)
          .map(([ecosystem, deps]) => ({ ecosystem, deps }))
          .sort((a, b) => b.deps - a.deps),
        sizeHistogram: histogram(
          ok.map((s) => num(s.deps_total)),
          [0, 10, 50, 100, 250, 500, 1000],
          (a, b) => (b === undefined ? `≥ ${a}` : `${a}–${b - 1}`),
        ),
        total: ok.length,
        today: ok.filter((s) => num(s.at) >= now - DAY).length,
        week: ok.filter((s) => num(s.at) >= now - 7 * DAY).length,
        month: ok.filter((s) => num(s.at) >= now - 30 * DAY).length,
        failedPct: scans.length ? round((100 * (scans.length - ok.length)) / scans.length) : 0,
        avgDurationMs: durations.length ? round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
        p95DurationMs: pct(sortedDur, 95),
        topEcosystem: Object.entries(ecosystems).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
        avgDependencies: ok.length ? round(ok.reduce((a, s) => a + num(s.deps_total), 0) / ok.length) : 0,
      },
      vulns: {
        severitySeries,
        flagsSeries,
        topPackages: top("package"),
        topVulns: top("vuln_id"),
        cvssHistogram: histogram(cvssValues, [0, 2, 4, 6, 7, 8, 9], (a, b) =>
          b === undefined ? `${a}–10` : `${a}–${b}`,
        ),
        epssScatter,
        ageHistogram: histogram(ageDays, [0, 30, 90, 180, 365, 730, 1825], (a, b) =>
          b === undefined ? `≥ ${a / 365} años` : a < 365 ? `${a}–${b} d` : `${a / 365}–${b / 365} años`,
        ),
        unique: uv.length,
        critical: vulnCount("critical"),
        high: vulnCount("high"),
        kev: sevByVuln((f) => Boolean(num(f.kev))),
        malware: sevByVuln((f) => Boolean(num(f.malware))),
        withExploit: sevByVuln((f) => Boolean(num(f.exploit))),
        avgEpss: (() => {
          const e = uv.filter((f) => f.epss !== null).map((f) => num(f.epss));
          return e.length ? round((100 * e.reduce((a, b) => a + b, 0)) / e.length, 2) : null;
        })(),
        avgCvss: cvssValues.length ? round(cvssValues.reduce((a, b) => a + b, 0) / cvssValues.length) : null,
        mostFrequentVuln: freqVuln,
        mostVulnerablePackage: freqPkg,
      },
      remediation: {
        fix,
        bumps: { major, minor },
        beforeAfter,
        withSafeVersionPct: sumObj(fix) ? round((100 * (fix.upgrade ?? 0)) / sumObj(fix)) : 0,
        noFixPct: sumObj(fix) ? round((100 * (fix["no-fix"] ?? 0)) / sumObj(fix)) : 0,
        majorPct: major + minor ? round((100 * major) / (major + minor)) : 0,
        quickFixes: (features["quick_fix"] ?? 0) + extension.quick_fix,
      },
      health: { alertsByKind, eol },
      extension: { scans: extension.scan, quickFixes: extension.quick_fix, fixAll: extension.fix_all },
      sources: {
        names: sourceNames,
        list: sources,
        latency: perSource((g) => {
          const c = sum(g, "calls");
          return c ? round(sum(g, "total_ms") / c) : null;
        }),
        errors: perSource((g) => sum(g, "errors")),
        hitRate: perSource((g) => {
          const l = sum(g, "cache_hits") + sum(g, "cache_misses");
          return l ? round((100 * sum(g, "cache_hits")) / l) : null;
        }),
        savedRequests: sum(srcRows, "cache_hits"),
      },
      users: {
        active: dau,
        cohorts,
        features: Object.entries(features)
          .map(([event, n]) => ({ event, n }))
          .sort((a, b) => b.n - a.n),
        githubLinkedPct: usersTotal ? round((100 * githubUsers) / usersTotal) : 0,
        active24h: actorsSince(now - DAY),
        active7d: actorsSince(now - 7 * DAY),
        newThisWeek: [...firstWeek.values()].filter((w) => w === week(now)).length,
      },
      cache: {
        bytes: cacheRows.reduce((a, r) => a + num(r.bytes), 0),
        bySource: cacheRows.map((r) => ({ source: String(r.src) || "otra", entries: num(r.n) })),
      },
      infra: {
        commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
        dbBytes: pages.page_count * size.page_size,
        dbTables,
        dbGrowth,
      },
    };
  }
}

function sumObj(o: Record<string, number>): number {
  return Object.values(o).reduce((a, b) => a + b, 0);
}

/** Une varias filas de métricas: suma conteos y promedia percentiles ponderando por peticiones. */
function mergeMetrics(rows: Row[]) {
  const requests = rows.reduce((a, r) => a + num(r.requests), 0);
  const w = (k: string) =>
    requests
      ? round(rows.reduce((a, r) => a + num(r[k]) * num(r.requests), 0) / requests)
      : round(rows.reduce((a, r) => a + num(r[k]), 0) / rows.length);
  const avg = (k: string) => {
    const v = rows.filter((r) => r[k] !== null).map((r) => num(r[k]));
    return v.length ? round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };
  const routes: Record<string, number> = {};
  const status: Record<string, number> = {};
  for (const r of rows) {
    addTo(routes, json(r.by_route_json, {}));
    addTo(status, json(r.by_status_json, {}));
  }
  return {
    requests,
    e4: rows.reduce((a, r) => a + num(r.errors_4xx), 0),
    e5: rows.reduce((a, r) => a + num(r.errors_5xx), 0),
    p50: w("p50"),
    p95: w("p95"),
    // p99: el peor del intervalo (conservador; los percentiles no se pueden sumar).
    p99: rows.reduce((a, r) => Math.max(a, num(r.p99)), 0),
    scans: rows.reduce((a, r) => a + num(r.scans), 0),
    hits: rows.reduce((a, r) => a + num(r.cache_hits), 0),
    misses: rows.reduce((a, r) => a + num(r.cache_misses), 0),
    rss: avg("rss_mb"),
    cpu: avg("cpu_pct"),
    routes,
    status,
  };
}

function slowestRoute(rows: Row[]): string | null {
  // Ruta con más tráfico en los minutos de peor p95 (aproximación sin percentiles por ruta persistidos).
  const worst = [...rows].sort((a, b) => num(b.p95) - num(a.p95))[0];
  if (!worst) return null;
  const routes = Object.entries(json<Record<string, number>>(worst.by_route_json, {})).sort(
    (a, b) => b[1] - a[1],
  );
  return routes[0]?.[0] ?? null;
}

export type AnalyticsSnapshot = ReturnType<Analytics["query"]>;
