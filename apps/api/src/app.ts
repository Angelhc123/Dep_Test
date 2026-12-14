import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import {
  EpssClient,
  ExploitsClient,
  fetchGithubProject,
  isProjectFile,
  DepsDevClient,
  EndOfLifeClient,
  OssIndexClient,
  renderCycloneDx,
  renderOpenVex,
  renderSarif,
  renderSpdx,
  KevClient,
  NvdClient,
  OsvClient,
  parseGithubRepo,
  RegistryClient,
  renderHtml,
  scanProject,
  SCANNER_VERSION,
  type ProjectFiles,
  type ScanSources,
  type ScanTarget,
  type VulnSource,
  VulnrichmentClient,
} from "@depscan/core";
import { randomToken, TokenCipher } from "./auth/crypto.js";
import { ensureSession, githubTokenOf, ownerKey, registerAuth, type AuthContext } from "./auth/routes.js";
import { isAdmin, type Config } from "./config.js";
import { Database, type StoredScan } from "./db.js";
import {
  Analytics,
  EXTENSION_EVENTS,
  FEATURE_EVENTS,
  RANGES,
  STAGES,
  type ExtensionEvent,
  type FeatureEvent,
  type RangeKey,
} from "./analytics.js";
import { anonymizeIp, PRIVACY_POLICY_VERSION, registerPrivacy } from "./privacy.js";
import { renderPdf } from "./report/pdf.js";
import { Telemetry, toPrometheus } from "./telemetry.js";

export interface AppDeps {
  config: Config;
  /** Para pruebas: fuentes simuladas en lugar de OSV/NVD reales. */
  sources?: ScanSources;
  fetchGithub?: typeof fetchGithubProject;
  /** Para pruebas: fetch simulado para OAuth y la API de GitHub. */
  fetchImpl?: typeof fetch;
  /** Para pruebas: destino de los logs JSON (por defecto, stdout). */
  logStream?: { write(msg: string): void };
}

interface ScanBody {
  name?: string;
  files?: { path: string; content: string }[];
  github?: string;
  options?: { estimate?: boolean; enrichNvd?: boolean; includeDev?: boolean; remediation?: boolean };
}

const MAX_BODY = 25 * 1024 * 1024;

const scanBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: { type: "string", maxLength: 200 },
    github: { type: "string", maxLength: 300 },
    files: {
      type: "array",
      maxItems: 200,
      items: {
        type: "object",
        required: ["path", "content"],
        additionalProperties: false,
        properties: { path: { type: "string", maxLength: 500 }, content: { type: "string" } },
      },
    },
    options: {
      type: "object",
      additionalProperties: false,
      properties: {
        estimate: { type: "boolean" },
        enrichNvd: { type: "boolean" },
        includeDev: { type: "boolean" },
        remediation: { type: "boolean" },
      },
    },
  },
} as const;

/** Normaliza rutas subidas: "/", sin "..", sin prefijos absolutos. */
function cleanPath(p: string): string {
  return p
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s && s !== "." && s !== "..")
    .join("/");
}

/** Nombre de archivo seguro para descargas: depscan-owner_repo-2026-10-13.pdf */
function downloadName(scan: StoredScan, ext: string): string {
  const name = scan.report.target.name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "proyecto";
  return `depscan-${name}-${scan.report.scannedAt.slice(0, 10)}.${ext}`;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // Nunca se registran cookies ni tokens, aunque un serializador los incluya.
      redact: ["req.headers.cookie", "req.headers.authorization", 'res.headers["set-cookie"]'],
      // La IP se guarda anonimizada (último octeto a 0): minimización de datos (Ley 29733).
      serializers: {
        req: (req: FastifyRequest) => ({
          method: req.method,
          url: req.url,
          remoteAddress: anonymizeIp(req.ip),
        }),
      },
      ...(deps.logStream ? { stream: deps.logStream } : {}),
    },
    // ID de correlación: se respeta el X-Request-Id entrante (si es seguro) o se genera uno.
    // Aparece como "reqId" en cada línea de log y se devuelve en la cabecera X-Request-Id.
    requestIdHeader: false,
    genReqId: (req) => {
      const h = req.headers["x-request-id"];
      return typeof h === "string" && /^[\w.-]{1,64}$/.test(h) ? h : randomUUID();
    },
    bodyLimit: MAX_BODY,
    trustProxy: true, // Railway pone un proxy delante: la IP y el protocolo reales llegan en X-Forwarded-*
  });

  const db = new Database(config.dataDir);
  const telemetry = new Telemetry(SCANNER_VERSION);
  const cache = telemetry.instrumentCache(db.cache());
  const osv = new OsvClient({ cache });
  const off = (name: string) => config.sourcesOff.includes(name);
  // Cada fuente se mide (latencia, errores, 429) con un decorador, sin modificarla.
  const sources: ScanSources = telemetry.instrumentSources(
    deps.sources ?? {
      osv,
      nvd: new NvdClient({ apiKey: config.nvdApiKey, cache }),
      registry: new RegistryClient({ cache }),
      // Priorización (Fase 2): cada fuente se puede apagar con SOURCES_OFF.
      ...(off("vulnrichment") ? {} : { vulnrichment: new VulnrichmentClient({ cache }) }),
      ...(off("kev") ? {} : { kev: new KevClient({ cache }) }),
      ...(off("epss") ? {} : { epss: new EpssClient({ cache }) }),
      ...(off("exploits") ? {} : { exploits: new ExploitsClient({ cache }) }),
      // deps.dev: transitivas de Maven/Gradle sin lockfile (Fase 5), licencias y Scorecard (Fase 7).
      ...(off("depsdev") ? {} : depsDevSources(new DepsDevClient({ cache }))),
      // Fin de soporte de runtimes y frameworks (Fase 7).
      ...(off("endoflife") ? {} : { lifecycle: new EndOfLifeClient({ cache }) }),
      // CocoaPods (Fase 6): solo con credenciales de OSS Index.
      ...(config.ossIndex && !off("ossindex")
        ? { ossIndex: new OssIndexClient({ ...config.ossIndex, cache }) }
        : {}),
    },
  );
  const vulnSource: VulnSource = deps.sources?.osv ?? osv;
  const fetchGithub = deps.fetchGithub ?? fetchGithubProject;

  let secret = config.sessionSecret;
  if (!secret) {
    secret = randomToken();
    if (config.google || config.github) {
      app.log.warn(
        "SESSION_SECRET no está definido: los tokens de GitHub guardados no sobrevivirán un reinicio",
      );
    }
  }
  const auth: AuthContext = {
    db,
    config,
    cipher: new TokenCipher(secret),
    fetchImpl: deps.fetchImpl ?? fetch,
  };

  // Telemetría persistente: volcado cada minuto, compactación y purga cada hora.
  const analytics = new Analytics(db.connection(), secret);
  const flushTimer = setInterval(() => analytics.flush(telemetry), 60_000);
  flushTimer.unref();
  const maintenanceTimer = setInterval(() => analytics.maintenance(), 3600_000);
  maintenanceTimer.unref();
  analytics.maintenance();

  app.addHook("onClose", async () => {
    clearInterval(flushTimer);
    clearInterval(maintenanceTimer);
    analytics.flush(telemetry);
    db.close();
  });
  const purge = setInterval(() => db.purgeExpired(), 6 * 3600_000);
  purge.unref();

  /** Cliente que hace la petición (cabecera X-Depscan-Client de la web); el resto cuenta como "api". */
  const clientOf = (req: FastifyRequest) => {
    const c = req.headers["x-depscan-client"];
    return c === "web" || c === "cli" || c === "vscode" ? c : "api";
  };

  /** Evento de uso: solo si el usuario aceptó las estadísticas con la política vigente. */
  const track = (req: FastifyRequest, event: FeatureEvent) => {
    if (!req.user) return;
    const ok = db
      .getConsents(req.user.id)
      .some((c) => c.kind === "analytics" && c.granted && c.policyVersion === PRIVACY_POLICY_VERSION);
    if (ok) analytics.recordFeature(req.user.id, event, clientOf(req));
  };

  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  app.addHook("onSend", async (req, reply) => {
    reply.header("X-Request-Id", req.id);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    reply.status(status).send({ error: status >= 500 ? "Error interno del servidor" : err.message });
  });

  app.addHook("onResponse", async (req, reply) => {
    // Archivos de la web agrupados en "(web)": evita una serie por cada asset con hash.
    const r = req.routeOptions.url;
    const route =
      r?.startsWith("/api/") || r === "/metrics" ? r : req.url.startsWith("/api/") ? "/api/*" : "(web)";
    telemetry.recordRequest(req.method, route, reply.statusCode, reply.elapsedTime);
  });

  await registerAuth(app, auth);
  await registerPrivacy(app, auth);

  // ---------- Telemetría ----------
  // Solo el administrador (sesión con un correo en ADMIN_EMAILS) o, para colectores externos
  // (Grafana/Prometheus), un Bearer token válido. Si METRICS_TOKEN no está configurado, ese
  // segundo camino queda deshabilitado (ya no se abre a cualquiera por defecto).
  const metricsAllowed = (req: FastifyRequest) =>
    isAdmin(config, req.user) ||
    (Boolean(config.metricsToken) && req.headers.authorization === `Bearer ${config.metricsToken}`);

  /** Cada consulta del administrador a la telemetría queda registrada (auditoría). */
  const auditAdmin = (req: FastifyRequest) => {
    if (req.user && isAdmin(config, req.user)) db.recordAdminAccess(req.user.id, "metrics", req.url);
  };

  app.get<{ Querystring: { range?: RangeKey } }>(
    "/api/metrics",
    {
      schema: {
        querystring: {
          type: "object",
          properties: { range: { type: "string", enum: Object.keys(RANGES), default: "24h" } },
        },
      },
    },
    async (req, reply) => {
      if (!metricsAllowed(req)) return reply.status(401).send({ error: "Token de métricas requerido" });
      auditAdmin(req);
      analytics.flush(telemetry);
      return reply.header("Cache-Control", "no-store").send({
        ...telemetry.snapshot(db.stats()),
        analytics: analytics.query(req.query.range ?? "24h"),
      });
    },
  );

  /** Eventos de uso enviados por la web (lista cerrada; se ignoran sin consentimiento). */
  app.post<{ Body: { event: FeatureEvent } }>(
    "/api/events",
    {
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          required: ["event"],
          additionalProperties: false,
          properties: { event: { type: "string", enum: [...FEATURE_EVENTS] } },
        },
      },
    },
    async (req, reply) => {
      track(req, req.body.event);
      return reply.status(204).send();
    },
  );

  /**
   * Telemetría opcional de la extensión de VS Code: solo conteos (escaneos y correcciones), sin
   * usuario, IP, rutas ni nombres de paquetes. La extensión no llama aquí si la telemetría de
   * VS Code está desactivada.
   */
  app.post<{ Body: { events: Partial<Record<ExtensionEvent, number>> } }>(
    "/api/telemetry/extension",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          required: ["events"],
          additionalProperties: false,
          properties: {
            events: {
              type: "object",
              additionalProperties: false,
              properties: Object.fromEntries(
                EXTENSION_EVENTS.map((e) => [e, { type: "integer", minimum: 0, maximum: 1000 }]),
              ),
            },
          },
        },
      },
    },
    async (req, reply) => {
      analytics.recordExtension(req.body.events);
      return reply.status(204).send();
    },
  );

  app.get("/metrics", async (req, reply) => {
    if (!metricsAllowed(req)) return reply.status(401).send({ error: "Token de métricas requerido" });
    auditAdmin(req);
    return reply
      .type("text/plain; version=0.0.4; charset=utf-8")
      .header("Cache-Control", "no-store")
      .send(toPrometheus(telemetry.snapshot(db.stats())));
  });

  /** Un escaneo privado (repo privado) solo lo ve su dueño; los demás, cualquiera con el enlace. */
  const readable = (req: FastifyRequest, id: string): StoredScan | null => {
    const scan = db.getScan(id);
    if (!scan) return null;
    if (scan.private && scan.owner !== ownerKey(req)) return null;
    return scan;
  };

  app.get("/api/health", async () => ({
    status: "ok",
    version: SCANNER_VERSION,
    db: db.ping(),
    nvdApiKey: Boolean(config.nvdApiKey),
    uptime: Math.round(process.uptime()),
  }));

  app.post<{ Body: ScanBody }>(
    "/api/scans",
    {
      schema: { body: scanBodySchema },
      config: { rateLimit: { max: config.scanRateLimit, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const body = req.body;
      let files: ProjectFiles;
      let target: ScanTarget;
      let isPrivate = false;

      if (body.github) {
        const ref = parseGithubRepo(body.github);
        if (!ref) {
          return reply
            .status(400)
            .send({ error: "Repositorio no válido: usa owner/repo o la URL de GitHub" });
        }
        try {
          // Con la cuenta de GitHub conectada se usa el token del usuario (permite repos privados).
          const token = githubTokenOf(auth, req.user) ?? config.githubToken;
          const gh = await fetchGithub(ref, { token });
          files = gh.files;
          isPrivate = gh.private;
          target = { name: `${ref.owner}/${ref.repo}`, source: "github", commit: gh.commit, ref: gh.ref };
        } catch (e) {
          return reply.status(422).send({ error: (e as Error).message });
        }
      } else if (body.files?.length) {
        files = new Map();
        for (const f of body.files) {
          const path = cleanPath(f.path);
          if (path && isProjectFile(path)) files.set(path, f.content);
        }
        target = { name: body.name?.trim() || "proyecto subido", source: "upload" };
      } else {
        return reply.status(400).send({ error: "Envía archivos (files) o un repositorio (github)" });
      }

      if (files.size === 0) {
        return reply.status(422).send({
          error:
            "No se encontraron manifiestos compatibles (package.json, lockfiles, requirements*.txt, pyproject.toml, Pipfile…)",
        });
      }

      const session = ensureSession(db, req, reply);
      const owner = req.user ? `user:${req.user.id}` : `anon:${session.id}`;
      const opts = body.options ?? {};
      let report;
      // Duración de cada etapa del escaneo, a partir de los avisos de progreso del motor.
      const stages: Record<string, number> = {};
      let stageStart = Date.now();
      let stageName: string | null = null;
      try {
        report = await scanProject(files, sources, {
          target,
          estimate: opts.estimate ?? false,
          enrichNvd: opts.enrichNvd ?? false,
          includeDev: opts.includeDev ?? true,
          remediation: opts.remediation ?? true,
          onProgress: (_stage, percent) => {
            const now = Date.now();
            if (stageName) stages[stageName] = (stages[stageName] ?? 0) + (now - stageStart);
            stageName = STAGES.find(([p]) => p === percent)?.[1] ?? null;
            stageStart = now;
          },
        });
      } catch (err) {
        telemetry.recordScanFailure();
        analytics.recordScanFailure(randomUUID(), clientOf(req), target.source);
        throw err;
      }
      const saved = { ...report, id: randomUUID() };
      db.saveScan(saved, owner, isPrivate);
      analytics.recordScan({
        id: saved.id,
        report,
        client: clientOf(req),
        targetKey: `${owner}|${target.name}`,
        isPrivate,
        stages,
      });
      track(req, "scan_created");
      const s = report.summary;
      telemetry.recordScan({
        source: target.source,
        risk: s.risk,
        dependencies: s.dependencies,
        vulnerableDependencies: s.vulnerableDependencies,
        durationMs: report.durationMs,
      });
      // Evento de negocio estructurado: se puede filtrar en los logs con event="scan".
      req.log.info(
        {
          event: "scan",
          scanId: saved.id,
          source: target.source,
          owner: owner.split(":")[0],
          dependencies: s.dependencies,
          vulnerable: s.vulnerableDependencies,
          risk: s.risk,
          durationMs: report.durationMs,
        },
        "escaneo completado",
      );
      return reply.status(201).send({ ...saved, private: isPrivate });
    },
  );

  app.get<{ Querystring: { limit?: number; offset?: number } }>(
    "/api/scans",
    {
      schema: {
        querystring: {
          type: "object",
          properties: {
            limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
            offset: { type: "integer", minimum: 0, default: 0 },
          },
        },
      },
    },
    async (req) => {
      const owner = ownerKey(req);
      return owner
        ? db.listScans(owner, req.query.limit ?? 20, req.query.offset ?? 0)
        : { items: [], total: 0 };
    },
  );

  app.get<{ Params: { id: string } }>("/api/scans/:id", async (req, reply) => {
    const scan = readable(req, req.params.id);
    if (!scan) return reply.status(404).send({ error: "Escaneo no encontrado" });
    return {
      ...scan.report,
      private: scan.private,
      mine: scan.owner !== null && scan.owner === ownerKey(req),
    };
  });

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    "/api/scans/:id/report.html",
    async (req, reply) => {
      const scan = readable(req, req.params.id);
      if (!scan) return reply.status(404).send({ error: "Escaneo no encontrado" });
      const disposition = req.query.download ? "attachment" : "inline";
      track(req, req.query.download ? "report_html_download" : "report_html");
      return reply
        .type("text/html; charset=utf-8")
        .header("Content-Disposition", `${disposition}; filename="${downloadName(scan, "html")}"`)
        .header("Cache-Control", "private, no-store")
        .send(renderHtml(scan.report));
    },
  );

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    "/api/scans/:id/report.pdf",
    async (req, reply) => {
      const scan = readable(req, req.params.id);
      if (!scan) return reply.status(404).send({ error: "Escaneo no encontrado" });
      const pdf = await renderPdf(scan.report);
      track(req, "report_pdf");
      const disposition = req.query.download === "0" ? "inline" : "attachment";
      return reply
        .type("application/pdf")
        .header("Content-Disposition", `${disposition}; filename="${downloadName(scan, "pdf")}"`)
        .header("Cache-Control", "private, no-store")
        .send(pdf);
    },
  );

  // Fase 9: SARIF (GitHub Code Scanning), SBOM CycloneDX/SPDX y plantilla OpenVEX.
  const EXPORTS = {
    sarif: { render: renderSarif, ext: "sarif", type: "application/sarif+json" },
    cyclonedx: { render: renderCycloneDx, ext: "cdx.json", type: "application/vnd.cyclonedx+json" },
    spdx: { render: renderSpdx, ext: "spdx.json", type: "application/spdx+json" },
    openvex: { render: renderOpenVex, ext: "openvex.json", type: "application/json" },
  } as const;
  app.get<{ Params: { id: string; format: string } }>("/api/scans/:id/export/:format", async (req, reply) => {
    const exp = EXPORTS[req.params.format as keyof typeof EXPORTS];
    if (!exp)
      return reply.status(400).send({ error: "Formato no válido (sarif, cyclonedx, spdx u openvex)" });
    const scan = readable(req, req.params.id);
    if (!scan) return reply.status(404).send({ error: "Escaneo no encontrado" });
    track(req, `export_${req.params.format as keyof typeof EXPORTS}`);
    return reply
      .type(`${exp.type}; charset=utf-8`)
      .header("Content-Disposition", `attachment; filename="${downloadName(scan, exp.ext)}"`)
      .header("Cache-Control", "private, no-store")
      .send(exp.render(scan.report));
  });

  app.delete<{ Params: { id: string } }>("/api/scans/:id", async (req, reply) => {
    const owner = ownerKey(req);
    if (owner && db.deleteScan(req.params.id, owner)) {
      track(req, "scan_deleted");
      return reply.status(204).send();
    }
    return reply.status(404).send({ error: "Escaneo no encontrado" });
  });

  app.get<{ Params: { id: string } }>("/api/vulns/:id", async (req, reply) => {
    if (!/^[A-Za-z0-9._:-]{3,80}$/.test(req.params.id))
      return reply.status(400).send({ error: "ID no válido" });
    const v = await vulnSource.getVulnerability(req.params.id);
    return v ?? reply.status(404).send({ error: "Vulnerabilidad no encontrada en OSV" });
  });

  app.all("/api/*", async (_req, reply) => reply.status(404).send({ error: "Ruta no encontrada" }));

  // Interfaz web (build de Vite) con fallback a index.html para la SPA.
  if (existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.status(404).send({ error: "Ruta no encontrada" });
    });
  } else {
    app.log.warn(`No existe ${config.webDist}: se sirve solo la API (ejecuta npm run build)`);
  }

  return app;
}

/** Un mismo cliente de deps.dev sirve como grafo de transitivas y como fuente de metadatos. */
function depsDevSources(client: DepsDevClient): { graph: DepsDevClient; metadata: DepsDevClient } {
  return { graph: client, metadata: client };
}
