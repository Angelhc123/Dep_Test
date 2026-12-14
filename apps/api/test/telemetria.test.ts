import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import type { Finding, OsvVulnerability, ScanReport, VulnSource } from "@depscan/core";
import { buildApp } from "../src/app.js";
import { Analytics, K_ANONYMITY } from "../src/analytics.js";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/db.js";
import { Telemetry, toPrometheus } from "../src/telemetry.js";

const MIN = 60_000;
const T0 = Date.parse("2026-12-13T12:00:00Z");

/** Reporte mínimo con un hallazgo por paquete. */
function report(packages: string[], extra: Partial<ScanReport> = {}): ScanReport {
  const findings = packages.map(
    (name) =>
      ({
        dependency: {
          name,
          ecosystem: "npm",
          declared: "",
          resolved: "1.0.0",
          resolution: "lockfile",
          direct: true,
          dev: false,
          path: [name],
          sourceFile: "package-lock.json",
        },
        vulnerabilities: [
          {
            id: `CVE-${name}`,
            aliases: [],
            summary: "",
            severity: "high",
            cvss: 7.5,
            severitySource: "osv-cvss",
            fixedIn: ["2.0.0"],
            references: [],
            published: "2026-01-01T00:00:00Z",
          },
        ],
        maxSeverity: "high",
        minSafeVersion: "2.0.0",
        majorBump: true,
        unfixed: [],
        risk: "red",
      }) as Finding,
  );
  return {
    scannedAt: new Date(T0).toISOString(),
    scannerVersion: "t",
    target: { name: "proyecto-secreto", source: "upload" },
    manifests: [],
    summary: {
      dependencies: 10,
      direct: 4,
      transitive: 6,
      unresolved: 0,
      vulnerableDependencies: packages.length,
      bySeverity: { critical: 0, high: packages.length, medium: 0, low: 0, unknown: 0 },
      risk: packages.length ? "red" : "green",
    },
    findings,
    dependencies: findings.map((f) => f.dependency),
    warnings: [],
    durationMs: 1500,
    ...extra,
  };
}

describe("Telemetría persistente (Analytics)", () => {
  it("vuelca los minutos cerrados a SQLite y sobreviven a un reinicio", () => {
    const dir = mkdtempSync(join(tmpdir(), "depscan-tel-"));
    let now = T0;
    const tel = new Telemetry("t", () => now);
    tel.recordRequest("GET", "/api/health", 200, 12);
    tel.recordRequest("GET", "/api/health", 503, 40);
    tel.recordRequest("POST", "/api/scans", 429, 5);
    now += MIN; // cierra el minuto
    let db = new Database(dir);
    expect(new Analytics(db.connection(), "s", () => now).flush(tel)).toBe(1);
    db.close();

    // "Reinicio": nueva conexión y nueva instancia, sin memoria previa.
    db = new Database(dir);
    const a = new Analytics(db.connection(), "s", () => now);
    expect(a.flush(tel)).toBe(0); // no vuelve a escribir lo ya guardado
    const q = a.query("1h");
    expect(q.http.series.reduce((s, p) => s + p.requests, 0)).toBe(3);
    expect(q.http.series.reduce((s, p) => s + p.errors5xx, 0)).toBe(1);
    expect(q.http.series.reduce((s, p) => s + p.errors4xx, 0)).toBe(1);
    expect(q.http.responses429).toBe(1);
    expect(q.http.byStatus).toEqual({ "2xx": 1, "4xx": 1, "5xx": 1 });
    expect(q.http.byRoute[0]).toEqual({ route: "GET /api/health", count: 2 });
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("mide cada fuente externa: llamadas, errores, 429 y aciertos de caché", async () => {
    let now = T0;
    const tel = new Telemetry("t", () => now);
    const fail429 = Object.assign(new Error("límite"), { status: 429 });
    const sources = tel.instrumentSources({
      osv: { queryBatch: async (q) => q.map(() => []), getVulnerability: async () => null },
      nvd: { getCve: async () => Promise.reject(fail429) },
    });
    await sources.osv.queryBatch([{ name: "a", ecosystem: "npm", version: "1.0.0" }]);
    await expect(sources.nvd!.getCve("CVE-1")).rejects.toThrow("límite");
    const cache = tel.instrumentCache({
      get: async (k) => (k.startsWith("osv:") ? "x" : undefined),
      set: async () => {},
    });
    await cache.get("osv:vuln:1");
    await cache.get("nvd:cve:1");
    now += MIN;
    const db = new Database(":memory:");
    const a = new Analytics(db.connection(), "s", () => now);
    a.flush(tel);
    const list = Object.fromEntries(a.query("1h").sources.list.map((s) => [s.source, s]));
    expect(list.osv).toMatchObject({ calls: 1, errors: 0, hitRate: 100, status: "ok" });
    expect(list.nvd).toMatchObject({ calls: 1, errors: 1, rateLimited: 1, hitRate: 0, status: "caída" });

    // Los mismos contadores, acumulados, en el formato Prometheus.
    const prom = toPrometheus(
      tel.snapshot({ cacheEntries: 0, activeSessions: 0, loggedInSessions: 0, users: 0, scansStored: 0 }),
    );
    expect(prom).toContain('depscan_source_calls_total{source="osv"} 1');
    expect(prom).toContain('depscan_source_rate_limited_total{source="nvd"} 1');
    expect(prom).toContain('depscan_source_cache_hits_total{source="osv"} 1');
    db.close();
  });

  it("los rankings de paquetes y CVE solo muestran lo visto en ≥ k proyectos distintos", () => {
    const db = new Database(":memory:");
    const a = new Analytics(db.connection(), "s", () => T0);
    // "comun" aparece en k proyectos; "raro", en uno solo.
    for (let i = 0; i < K_ANONYMITY; i++) {
      a.recordScan({
        id: `s${i}`,
        report: report(["comun"]),
        client: "web",
        targetKey: `user:${i}|p`,
        isPrivate: false,
        stages: {},
      });
    }
    a.recordScan({
      id: "x",
      report: report(["raro"]),
      client: "web",
      targetKey: "user:99|p",
      isPrivate: false,
      stages: {},
    });
    const q = a.query("24h");
    expect(q.vulns.topPackages).toEqual([{ key: "npm:comun", projects: K_ANONYMITY }]);
    expect(q.vulns.topVulns).toEqual([{ key: "CVE-comun", projects: K_ANONYMITY }]);
    expect(q.vulns.unique).toBe(2); // los conteos agregados sí incluyen todo
    db.close();
  });

  it("los escaneos de repos privados no alimentan los rankings", () => {
    const db = new Database(":memory:");
    const a = new Analytics(db.connection(), "s", () => T0);
    for (let i = 0; i < K_ANONYMITY; i++) {
      a.recordScan({
        id: `p${i}`,
        report: report(["interno"]),
        client: "web",
        targetKey: `u${i}|p`,
        isPrivate: true,
        stages: {},
      });
    }
    expect(a.query("24h").vulns.topPackages).toEqual([]);
    expect(a.query("24h").scans.total).toBe(K_ANONYMITY);
    db.close();
  });

  it("calcula escaneos, etapas, remediación y la evolución antes/después de un proyecto", () => {
    let now = T0;
    const db = new Database(":memory:");
    const a = new Analytics(db.connection(), "s", () => now);
    a.recordScan({
      id: "1",
      report: report(["lodash"]),
      client: "web",
      targetKey: "u|p",
      isPrivate: false,
      stages: { "Consultar OSV": 300 },
    });
    now += 10 * MIN;
    a.recordScan({
      id: "2",
      report: report([]),
      client: "api",
      targetKey: "u|p",
      isPrivate: false,
      stages: { "Consultar OSV": 100 },
    });
    a.recordScanFailure("3", "web", "github");
    const q = a.query("24h");
    expect(q.scans.total).toBe(2);
    expect(q.scans.failedPct).toBeCloseTo(33.3, 1);
    expect(q.scans.byOrigin.keys).toEqual(["api · upload", "web · upload"]);
    expect(q.scans.stages.find((s) => s.stage === "Consultar OSV")?.avgMs).toBe(200);
    expect(q.remediation.fix.upgrade).toBe(1);
    expect(q.remediation.bumps).toEqual({ major: 1, minor: 0 });
    expect(q.remediation.beforeAfter).toEqual({ improved: 1, same: 0, worse: 0, redToGreen: 1 });
    expect(q.scans.byEcosystem).toEqual([{ ecosystem: "npm", deps: 1 }]);
    db.close();
  });

  it("compacta los minutos viejos en horas sin perder los totales", () => {
    let now = T0;
    const tel = new Telemetry("t", () => now);
    for (let i = 0; i < 3; i++) {
      tel.recordRequest("GET", "/x", 200, 10);
      now += MIN;
    }
    const db = new Database(":memory:");
    const a = new Analytics(db.connection(), "s", () => now);
    a.flush(tel);
    now += 8 * 86_400_000; // pasa el plazo de 7 días de los minutos
    a.maintenance();
    const conn = db.connection();
    expect((conn.prepare("SELECT COUNT(*) n FROM metrics_minute").get() as { n: number }).n).toBe(0);
    expect((conn.prepare("SELECT SUM(requests) n FROM metrics_hour").get() as { n: number }).n).toBe(3);
    expect(a.query("30d").http.series.reduce((s, p) => s + p.requests, 0)).toBe(3);
    db.close();
  });

  it("los seudónimos son estables e irreversibles", () => {
    const db = new Database(":memory:");
    const a = new Analytics(db.connection(), "secreto", () => T0);
    expect(a.pseudonym("user:1")).toBe(a.pseudonym("user:1"));
    expect(a.pseudonym("user:1")).not.toBe(a.pseudonym("user:2"));
    expect(a.pseudonym("user:1")).not.toContain("user");
    expect(new Analytics(db.connection(), "otro", () => T0).pseudonym("user:1")).not.toBe(
      a.pseudonym("user:1"),
    );
    db.close();
  });
});

describe("Telemetría por la API", () => {
  const vuln: OsvVulnerability = {
    id: "GHSA-t",
    aliases: ["CVE-2024-9"],
    database_specific: { severity: "HIGH" },
    affected: [
      {
        package: { name: "lodash", ecosystem: "npm" },
        ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.21" }] }],
      },
    ],
  };
  const osv: VulnSource = {
    queryBatch: async (qs) => qs.map((q) => (q.name === "lodash" ? [vuln.id] : [])),
    getVulnerability: async () => vuln,
  };
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    const json = (b: unknown) =>
      new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
    if (url.startsWith("https://github.com/login/oauth/access_token"))
      return json({ access_token: "t", scope: "" });
    if (url === "https://api.github.com/user")
      return json({ id: 9, login: "jefa", name: "Jefa Admin", avatar_url: null });
    if (url === "https://api.github.com/user/emails")
      return json([{ email: "jefa@example.com", primary: true, verified: true }]);
    return new Response("{}", { status: 404 });
  };
  let app: FastifyInstance;
  const cookieOf = (res: LightMyRequestResponse) => {
    const c = res.cookies.find((x) => x.name === "depscan_sid");
    return c ? `depscan_sid=${c.value}` : "";
  };
  let cookie = "";

  beforeAll(async () => {
    app = await buildApp({
      config: {
        ...loadConfig({ ADMIN_EMAILS: "jefa@example.com" }),
        dataDir: ":memory:",
        webDist: "/no-existe",
        logLevel: "silent",
        sessionSecret: "s",
        publicUrl: "http://localhost:3000",
        github: { clientId: "id", clientSecret: "sec" },
      },
      sources: { osv },
      fetchImpl: fakeFetch,
    });
    const start = await app.inject({ url: "/api/auth/github/login" });
    const state = new URL(start.headers.location as string).searchParams.get("state")!;
    cookie = cookieOf(
      await app.inject({
        url: `/api/auth/github/callback?code=c&state=${state}`,
        headers: { cookie: cookieOf(start) },
      }),
    );
  });
  afterAll(() => app.close());

  const scan = () =>
    app.inject({
      method: "POST",
      url: "/api/scans",
      headers: { cookie, "x-depscan-client": "web" },
      payload: {
        name: "proyecto-confidencial",
        files: [{ path: "package.json", content: JSON.stringify({ dependencies: { lodash: "4.17.15" } }) }],
      },
    });
  it("GET /api/metrics devuelve la analítica del rango pedido y rechaza rangos inválidos", async () => {
    await scan();
    const res = await app.inject({ url: "/api/metrics?range=7d", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const m = res.json();
    expect(m.analytics.range).toBe("7d");
    expect(m.analytics.scans.total).toBeGreaterThanOrEqual(1);
    expect(m.analytics.scans.byOrigin.keys).toContain("web · upload");
    expect(m.analytics.scans.stages.some((s: { avgMs: number }) => s.avgMs >= 0)).toBe(true);
    expect((await app.inject({ url: "/api/metrics?range=10y", headers: { cookie } })).statusCode).toBe(400);
  });

  it("la telemetría nunca expone correos, nombres, IDs de usuario ni nombres de proyecto", async () => {
    const me = (await app.inject({ url: "/api/auth/me", headers: { cookie } })).json();
    const body = (await app.inject({ url: "/api/metrics?range=24h", headers: { cookie } })).body;
    for (const secret of ["jefa@example.com", "Jefa Admin", "jefa", me.user.id, "proyecto-confidencial"]) {
      expect(body).not.toContain(secret);
    }
  });

  it("sin consentimiento no se registran eventos de uso; con consentimiento sí", async () => {
    const usuarios = async () =>
      (await app.inject({ url: "/api/metrics?range=24h", headers: { cookie } })).json().analytics.users;
    await app.inject({
      method: "POST",
      url: "/api/events",
      headers: { cookie },
      payload: { event: "compare" },
    });
    expect((await usuarios()).features).toEqual([]);

    await app.inject({
      method: "PUT",
      url: "/api/me/consent",
      headers: { cookie },
      payload: { kind: "analytics", granted: true },
    });
    const ev = await app.inject({
      method: "POST",
      url: "/api/events",
      headers: { cookie },
      payload: { event: "compare" },
    });
    expect(ev.statusCode).toBe(204);
    await scan();
    const u = await usuarios();
    expect(u.features).toEqual(
      expect.arrayContaining([
        { event: "compare", n: 1 },
        { event: "scan_created", n: 1 },
      ]),
    );
    expect(u.active24h).toBe(1);

    // Eventos fuera de la lista cerrada: rechazados.
    const bad = await app.inject({
      method: "POST",
      url: "/api/events",
      headers: { cookie },
      payload: { event: "teclas" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("la extensión de VS Code envía solo conteos anónimos, de una lista cerrada", async () => {
    const send = (events: Record<string, number>) =>
      app.inject({ method: "POST", url: "/api/telemetry/extension", payload: { events } });
    expect((await send({ scan: 3, quick_fix: 2 })).statusCode).toBe(204);
    expect((await send({ quick_fix: 1, fix_all: 1 })).statusCode).toBe(204);
    // Lo que no está en la lista se descarta (nunca llegan rutas ni nombres de paquetes) y los
    // valores absurdos se rechazan.
    await send({ "node_modules/lodash": 1 });
    expect((await send({ scan: 5000 })).statusCode).toBe(400);

    const a = (await app.inject({ url: "/api/metrics?range=24h", headers: { cookie } })).json().analytics;
    expect(a.extension).toEqual({ scans: 3, quickFixes: 3, fixAll: 1 });
    expect(a.remediation.quickFixes).toBeGreaterThanOrEqual(3);
  });
});

describe("Telemetría de salud (Fase 1)", () => {
  it("las alertas y el malware del reporte llegan a la pestaña Salud y a Vulnerabilidades", () => {
    const db = new Database(":memory:");
    const a = new Analytics(db.connection(), "s", () => T0);
    const r = report(["expresss"]);
    r.findings[0]!.vulnerabilities[0]!.malicious = true;
    r.alerts = [
      { kind: "malware", level: "critical", message: "m", source: "osv", id: "MAL-1" },
      { kind: "deprecated", level: "warning", message: "d", source: "registry:npm" },
      { kind: "yanked", level: "high", message: "y", source: "registry:PyPI" },
    ];
    a.recordScan({ id: "1", report: r, client: "web", targetKey: "u|p", isPrivate: false, stages: {} });
    const q = a.query("24h");
    expect(q.health.alertsByKind).toEqual({ malware: 1, deprecated: 1, yanked: 1 });
    expect(q.vulns.malware).toBe(1);
    db.close();
  });
});
