import {
  applyNvd,
  applyVulnrichment,
  buildFinding,
  dedupe,
  normalizeVulnerability,
  sortFindings,
  summarize,
} from "./analysis/analyze.js";
import { malwareAlerts, registryAlerts, sortAlerts } from "./analysis/health.js";
import {
  detectRuntimes,
  lifecycleAlert,
  unpinnedActionAlerts,
  metadataAlerts,
  purlWithoutVersion,
  type LifecycleSubject,
} from "./analysis/lifecycle.js";
import { buildRemediation } from "./analysis/remediation.js";
import {
  REPORT_VERSION,
  type Dependency,
  type Finding,
  type HealthAlert,
  type ProjectFiles,
  type ScanReport,
  type ScanTarget,
  type SourceStatus,
  type SuppressedVuln,
} from "./domain/types.js";
import { isAffected } from "./analysis/affected.js";
import { isVexFile, parseVex, suppressedEntry, vexFor, type VexStatement } from "./analysis/vex.js";
import { boundOpenRanges, probeVersion } from "./ecosystems/actions.js";
import { ecosystemPlugin } from "./ecosystems/index.js";
import { resolveProject } from "./resolver/resolve.js";
import { mapLimit } from "./sources/http.js";
import type {
  CveEnricher,
  CveInfo,
  DependencyGraphSource,
  EpssSource,
  ExploitSource,
  KevSource,
  LifecycleSource,
  OsvVulnerability,
  PackageMetadataSource,
  PackageQuery,
  RegistrySource,
  VulnSource,
} from "./sources/ports.js";

export const SCANNER_VERSION = "0.1.0";

/** Fallas únicas (por ID) que cumplen la condición. */
function countUnique(findings: Finding[], test: (v: Finding["vulnerabilities"][number]) => boolean): number {
  return new Set(findings.flatMap((f) => f.vulnerabilities.filter(test).map((v) => v.id))).size;
}

/** Máximo de paquetes cuyo estado se revisa en el registro por escaneo (directas primero). */
export const MAX_HEALTH_PACKAGES = 400;

export interface ScanSources {
  osv: VulnSource;
  nvd?: CveEnricher;
  registry?: RegistrySource;
  /** Respaldo de NVD (CISA Vulnrichment): CVSS y CWE de CVE que NVD no analizó. */
  vulnrichment?: CveEnricher;
  /** Priorización (docs/planificacion/PLAN_AMPLIACION.md §9): cada una es opcional y puede fallar sin romper el escaneo. */
  kev?: KevSource;
  epss?: EpssSource;
  exploits?: ExploitSource;
  /** Transitivas sin lockfile (Maven, Gradle, sbt…) desde un grafo resuelto (deps.dev). */
  graph?: DependencyGraphSource;
  /** Descubrimiento en los ecosistemas que OSV no cubre (CocoaPods). Requiere credenciales. */
  ossIndex?: VulnSource;
  /** Fin de soporte de runtimes y frameworks (endoflife.date). */
  lifecycle?: LifecycleSource;
  /** Licencias y OpenSSF Scorecard de las dependencias directas (deps.dev). */
  metadata?: PackageMetadataSource;
}

export interface ScanOptions {
  target: ScanTarget;
  /** Estimar versiones sin lockfile consultando el registro. */
  estimate?: boolean;
  /** Enriquecer con NVD (lento sin API key: 5 solicitudes / 30 s). */
  enrichNvd?: boolean;
  includeDev?: boolean;
  /** Calcular soluciones: versiones seguras, comandos y mitigaciones (por defecto true). */
  remediation?: boolean;
  /**
   * Alertas de salud (por defecto true): versión deprecada o retirada en el registro, fin de
   * soporte (endoflife.date), licencias y OpenSSF Scorecard (deps.dev).
   */
  health?: boolean;
  /** Fecha de referencia para el fin de soporte (pruebas). Por defecto, ahora. */
  now?: number;
  /** Declaraciones VEX adicionales a las del proyecto (.depscan-vex.json, *.openvex.json). */
  vex?: VexStatement[];
  /** Consultar KEV, EPSS, exploits y Vulnrichment si hay fuentes (por defecto true). */
  prioritize?: boolean;
  /** Umbral de EPSS para considerar explotable una falla (por defecto 0.1 = 10 %). */
  epssThreshold?: number;
  /** Avance para la interfaz: etapa y porcentaje aproximado. */
  onProgress?: (stage: string, percent: number) => void;
}

const queryKey = (q: PackageQuery) => `${q.ecosystem}|${q.name}|${q.version}`;

/**
 * Pipeline completo: manifiestos → versiones exactas → OSV (lote) → detalle →
 * NVD (opcional) → deduplicación, prioridad y versión segura → reporte.
 */
export async function scanProject(
  files: ProjectFiles,
  sources: ScanSources,
  opts: ScanOptions,
): Promise<ScanReport> {
  const started = Date.now();
  const progress = opts.onProgress ?? (() => undefined);

  progress("Leyendo manifiestos", 5);
  const resolved = await resolveProject(files, {
    estimate: opts.estimate,
    registry: sources.registry,
    includeDev: opts.includeDev,
    graph: sources.graph,
  });
  const warnings = [...resolved.warnings];
  const sourcesStatus: Record<string, SourceStatus> = {
    osv: "ok",
    nvd: opts.enrichNvd && sources.nvd ? "ok" : "disabled",
    registry: sources.registry ? "ok" : "disabled",
    depsDev: !sources.graph
      ? "disabled"
      : resolved.warnings.some((w) => w.startsWith("deps.dev no respondió"))
        ? "partial"
        : "ok",
  };
  const prioritize = opts.prioritize !== false;
  for (const k of ["vulnrichment", "kev", "epss", "exploits"] as const)
    sourcesStatus[k] = prioritize && sources[k] ? "ok" : "disabled";
  const deps = resolved.dependencies;

  // 1 consulta por name@version único, aunque aparezca en varios manifiestos.
  const queries = new Map<string, PackageQuery>();
  for (const d of deps) {
    if (!d.resolved) continue;
    const q = { name: d.name, ecosystem: d.ecosystem, version: d.resolved };
    queries.set(queryKey(q), q);
  }
  // Una sola fuente descubre en cada ecosistema: OSV, salvo los que declaran OSS Index.
  const discovery = (q: PackageQuery) => ecosystemPlugin(q.ecosystem).discovery ?? "osv";
  const queryList = [...queries.values()].filter((q) => discovery(q) === "osv");
  const ossList = [...queries.values()].filter((q) => discovery(q) === "ossindex");
  const byPackageList = [...queries.values()].filter((q) => discovery(q) === "osv-package");

  progress(`Consultando OSV (${queryList.length} paquetes)`, 20);
  const idsPerQuery = queryList.length ? await sources.osv.queryBatch(queryList) : [];
  const idsByKey = new Map<string, string[]>();
  queryList.forEach((q, i) => idsByKey.set(queryKey(q), idsPerQuery[i] ?? []));

  sourcesStatus.ossIndex = sources.ossIndex ? "ok" : "disabled";
  const ossIds = new Set<string>();
  if (ossList.length && sources.ossIndex) {
    try {
      const ids = await sources.ossIndex.queryBatch(ossList);
      ossList.forEach((q, i) => {
        idsByKey.set(queryKey(q), ids[i] ?? []);
        for (const id of ids[i] ?? []) ossIds.add(id);
      });
    } catch (e) {
      sourcesStatus.ossIndex = "unavailable";
      warnings.push(
        `OSS Index no respondió (${(e as Error).message}): ${ossList.length} paquete(s) sin verificar`,
      );
    }
  } else if (ossList.length) {
    warnings.push(
      `${ossList.length} paquete(s) de CocoaPods no se pudieron verificar: OSV no cubre ese ecosistema y OSS Index no está configurado (OSSINDEX_USER y OSSINDEX_TOKEN)`,
    );
  }

  const allIds = [...new Set(idsPerQuery.flat())];
  progress(`Descargando detalle de ${allIds.length + ossIds.size} vulnerabilidades`, 45);
  const details = new Map<string, OsvVulnerability>();
  await mapLimit(allIds, 8, async (id) => {
    const v = await sources.osv.getVulnerability(id);
    if (v && !v.withdrawn) details.set(id, v);
  });
  for (const id of ossIds) {
    const v = await sources.ossIndex!.getVulnerability(id);
    if (v) details.set(id, v);
  }
  // Ecosistemas cuya consulta por versión no evalúa rangos en OSV (GitHub Actions): se piden
  // todos los avisos del paquete y se evalúan aquí con el comparador propio.
  if (byPackageList.length && sources.osv.queryPackage) {
    const advisories = new Map<string, OsvVulnerability[]>();
    await mapLimit([...new Set(byPackageList.map((q) => `${q.ecosystem}|${q.name}`))], 6, async (key) => {
      const [ecosystem, name] = key.split("|") as [PackageQuery["ecosystem"], string];
      advisories.set(key, await sources.osv.queryPackage!(name, ecosystem).catch(() => []));
    });
    for (const q of byPackageList) {
      const ids: string[] = [];
      for (const v of advisories.get(`${q.ecosystem}|${q.name}`) ?? []) {
        if (v.withdrawn) continue;
        const entries = (v.affected ?? []).filter(
          (a) => a.package?.name?.toLowerCase() === q.name.toLowerCase(),
        );
        if (!isAffected(probeVersion(q.version), boundOpenRanges(entries), q.ecosystem)) continue;
        ids.push(v.id);
        details.set(v.id, v);
      }
      idsByKey.set(queryKey(q), ids);
    }
  }

  // Normaliza y deduplica por dependencia.
  const perDep = new Map<Dependency, ReturnType<typeof dedupe>>();
  for (const d of deps) {
    if (!d.resolved) continue;
    const ids = idsByKey.get(queryKey({ name: d.name, ecosystem: d.ecosystem, version: d.resolved })) ?? [];
    const items = ids.flatMap((id) => {
      const osv = details.get(id);
      return osv ? [normalizeVulnerability(osv, d)] : [];
    });
    if (items.length) perDep.set(d, dedupe(items, d.ecosystem));
  }

  if (opts.enrichNvd && sources.nvd) {
    const cves = [
      ...new Set(
        [...perDep.values()]
          .flat()
          .map((i) => i.vuln.id)
          .filter((id) => id.startsWith("CVE-")),
      ),
    ];
    progress(`Enriqueciendo ${cves.length} CVE con NVD`, 65);
    const nvdInfo = new Map<string, CveInfo | null>();
    let failed = 0;
    await mapLimit(cves, 4, async (id) => {
      try {
        nvdInfo.set(id, await sources.nvd!.getCve(id));
      } catch {
        failed++;
      }
    });
    if (failed) sourcesStatus.nvd = failed === cves.length ? "unavailable" : "partial";
    if (failed)
      warnings.push(`NVD: no se pudieron consultar ${failed} CVE (límite de uso o servicio no disponible)`);
    for (const items of perDep.values()) {
      for (const it of items) it.vuln = applyNvd(it.vuln, nvdInfo.get(it.vuln.id));
    }
  }

  const allItems = [...perDep.values()].flat();
  // Todas las CVE de cada falla (el ID canónico puede ser un GHSA o un MAL-).
  const cvesOf = (aliases: string[]) => aliases.filter((a) => a.startsWith("CVE-"));
  if (
    prioritize &&
    (sources.vulnrichment || sources.kev || sources.epss || sources.exploits) &&
    allItems.length
  ) {
    progress("Priorizando (KEV, EPSS, exploits)", 70);
    const cves = [...new Set(allItems.flatMap((i) => cvesOf(i.vuln.aliases)))];
    const fail = (name: string, part: number, total: number) => {
      if (!part) return;
      sourcesStatus[name] = part >= total ? "unavailable" : "partial";
      warnings.push(`${name}: sin datos para ${part} de ${total} CVE (servicio no disponible)`);
    };

    // Vulnrichment solo donde NVD no dio CVSS (respaldo, §5).
    if (sources.vulnrichment) {
      const targets = [
        ...new Set(
          allItems
            .filter((i) => i.vuln.severitySource !== "nvd")
            .flatMap((i) => cvesOf(i.vuln.aliases).slice(0, 1)),
        ),
      ];
      const info = new Map<string, CveInfo | null>();
      let failed = 0;
      await mapLimit(targets, 6, async (id) => {
        try {
          info.set(id, await sources.vulnrichment!.getCve(id));
        } catch {
          failed++;
        }
      });
      fail("vulnrichment", failed, targets.length);
      for (const it of allItems) {
        const id = cvesOf(it.vuln.aliases)[0];
        if (id) it.vuln = applyVulnrichment(it.vuln, info.get(id));
      }
    }

    const [kev, epss, exploits] = await Promise.all([
      sources.kev?.lookup(cves).catch(() => (fail("kev", 1, 1), null)),
      sources.epss?.scores(cves).catch(() => (fail("epss", 1, 1), null)),
      sources.exploits?.find(cves).catch(() => (fail("exploits", 1, 1), null)),
    ]);
    for (const it of allItems) {
      const ids = cvesOf(it.vuln.aliases);
      const k = ids.map((id) => kev?.get(id)).find(Boolean);
      // Con varias CVE en la misma falla, la puntuación EPSS más alta.
      const e = ids
        .map((id) => epss?.get(id))
        .filter((x) => x !== undefined)
        .sort((a, b) => b.score - a.score)[0];
      const x = [...new Map(ids.flatMap((id) => exploits?.get(id) ?? []).map((r) => [r.url, r])).values()];
      it.vuln = {
        ...it.vuln,
        ...(k ? { kev: k } : {}),
        ...(e ? { epss: e } : {}),
        ...(x.length ? { exploits: x } : {}),
        provenance: {
          ...it.vuln.provenance,
          ...(k ? { kev: "cisa-kev" } : {}),
          ...(e ? { epss: "first-epss" } : {}),
          ...(x.length ? { exploits: x[0]!.source } : {}),
        },
      };
    }
  }

  // VEX (Fase 9): lo que el proyecto declaró "no me afecta" o corregido sale de los hallazgos
  // antes de calcular el resumen, y queda registrado en report.suppressed.
  const vex = [...(opts.vex ?? [])];
  for (const [path, text] of files) {
    if (!isVexFile(path)) continue;
    try {
      vex.push(...parseVex(text, path));
    } catch (e) {
      warnings.push(`${path}: archivo VEX inválido (${(e as Error).message}); no se aplicó`);
    }
  }
  const suppressed: SuppressedVuln[] = [];
  if (vex.length) {
    for (const [d, items] of perDep) {
      const keep = items.filter((i) => {
        const s = vexFor(d, i.vuln, vex);
        if (s) suppressed.push(suppressedEntry(d, i.vuln.id, s));
        return !s;
      });
      if (keep.length) perDep.set(d, keep);
      else perDep.delete(d);
    }
  }

  progress("Analizando resultados", 75);
  const findings: Finding[] = sortFindings(
    [...perDep.entries()].map(([d, items]) => buildFinding(d, items, opts.epssThreshold)),
  );

  if (opts.remediation !== false && findings.length) {
    progress(`Calculando soluciones para ${findings.length} paquetes`, 85);
    let partial = 0;
    await mapLimit(findings, 6, async (f) => {
      const d = f.dependency;
      const ids =
        idsByKey.get(queryKey({ name: d.name, ecosystem: d.ecosystem, version: d.resolved ?? "" })) ?? [];
      const currentVulns = ids.flatMap((id) => details.get(id) ?? []);
      const [advisories, versions] = await Promise.all([
        sources.osv.queryPackage ? sources.osv.queryPackage(d.name, d.ecosystem).catch(() => null) : null,
        sources.registry ? sources.registry.listVersions(d.ecosystem, d.name).catch(() => null) : null,
      ]);
      f.remediation = buildRemediation({ finding: f, advisories, currentVulns, versions });
      if (!f.remediation.verified) partial++;
    });
    if (partial)
      warnings.push(
        `${partial} solución(es) calculadas con datos parciales (sin registro o sin avisos completos)`,
      );
  }

  // Alertas de salud: malware (ya detectado por OSV) y estado de la versión en el registro.
  const alerts: HealthAlert[] = malwareAlerts(findings);
  const registry = sources.registry;
  if (opts.health !== false && registry?.packageInfo) {
    const unique = new Map<string, Dependency[]>();
    for (const d of deps) {
      if (!d.resolved) continue;
      const k = `${d.ecosystem}|${d.name}`;
      unique.set(k, [...(unique.get(k) ?? []), d]);
    }
    // Directas primero; el tope evita miles de consultas en lockfiles enormes.
    const packages = [...unique.values()].sort(
      (a, b) => Number(b.some((d) => d.direct)) - Number(a.some((d) => d.direct)),
    );
    const checked = packages.slice(0, MAX_HEALTH_PACKAGES);
    progress(`Revisando el estado de ${checked.length} paquetes en el registro`, 92);
    let failed = 0;
    await mapLimit(checked, 8, async (group) => {
      const first = group[0]!;
      const info = await registry.packageInfo!(first.ecosystem, first.name).catch(() => {
        failed++;
        return null;
      });
      // Una alerta por versión instalada distinta (no por cada aparición en el árbol).
      const seen = new Set<string>();
      for (const d of group) {
        if (seen.has(d.resolved!)) continue;
        seen.add(d.resolved!);
        alerts.push(...registryAlerts(d, info));
      }
    });
    if (failed && sourcesStatus.registry === "ok")
      sourcesStatus.registry = failed === checked.length ? "unavailable" : "partial";
    if (packages.length > checked.length)
      warnings.push(
        `Estado en el registro (deprecados, retirados) revisado solo en ${checked.length} de ${packages.length} paquetes`,
      );
  }

  if (opts.health !== false)
    await lifecycleAndMetadata(files, deps, sources, opts, { alerts, warnings, sourcesStatus, progress });

  const unresolved = deps.filter((d) => !d.resolved).length;
  if (unresolved)
    warnings.push(`${unresolved} dependencia(s) sin versión determinable no se pudieron verificar`);
  const estimated = deps.filter((d) => d.resolution === "registry-estimate").length;
  if (estimated)
    warnings.push(`${estimated} versión(es) estimadas con el registro: pueden no coincidir con lo instalado`);

  progress("Listo", 100);
  return {
    scannedAt: new Date().toISOString(),
    scannerVersion: SCANNER_VERSION,
    target: opts.target,
    manifests: resolved.manifests,
    summary: {
      ...summarize(deps, findings),
      alerts: alerts.length,
      ...(sourcesStatus.kev !== "disabled" ? { kev: countUnique(findings, (v) => Boolean(v.kev)) } : {}),
      ...(sourcesStatus.exploits !== "disabled"
        ? { exploits: countUnique(findings, (v) => Boolean(v.exploits?.length)) }
        : {}),
    },
    findings,
    dependencies: deps,
    warnings,
    durationMs: Date.now() - started,
    reportVersion: REPORT_VERSION,
    sourcesStatus,
    alerts: sortAlerts(alerts),
    ...(suppressed.length ? { suppressed } : {}),
  };
}

/** Máximo de dependencias directas cuyas licencias y Scorecard se consultan por escaneo. */
export const MAX_METADATA_PACKAGES = 150;

/**
 * Fase 7: fin de soporte de frameworks (por su purl) y de runtimes declarados en el proyecto,
 * y licencias + Scorecard de las directas de producción. Cada fuente puede faltar o fallar
 * sin romper el escaneo; su estado queda en sourcesStatus.
 */
async function lifecycleAndMetadata(
  files: ProjectFiles,
  deps: Dependency[],
  sources: ScanSources,
  opts: ScanOptions,
  out: {
    alerts: HealthAlert[];
    warnings: string[];
    sourcesStatus: Record<string, SourceStatus>;
    progress: (stage: string, percent: number) => void;
  },
): Promise<void> {
  const { alerts, warnings, sourcesStatus, progress } = out;
  alerts.push(...unpinnedActionAlerts(deps));
  const now = opts.now ?? Date.now();
  const lifecycle = sources.lifecycle;
  sourcesStatus.endOfLife = lifecycle ? "ok" : "disabled";
  if (lifecycle) {
    progress("Revisando fin de soporte (endoflife.date)", 94);
    try {
      const subjects: (Omit<LifecycleSubject, "product"> & { productId: string })[] = [];
      // Frameworks: una consulta por paquete distinto (el índice purl se descarga una vez).
      const byPackage = new Map<string, Dependency[]>();
      for (const d of deps) {
        if (!d.resolved) continue;
        const k = purlWithoutVersion(d);
        byPackage.set(k, [...(byPackage.get(k) ?? []), d]);
      }
      for (const [purl, group] of byPackage) {
        const productId = await lifecycle.productForPurl(purl);
        if (!productId) continue;
        const seen = new Set<string>();
        for (const d of group.sort((a, b) => Number(b.direct) - Number(a.direct))) {
          if (seen.has(d.resolved!)) continue;
          seen.add(d.resolved!);
          subjects.push({ productId, version: d.resolved!, dependency: d });
        }
      }
      for (const r of detectRuntimes(files)) {
        // Las imágenes de contenedor se buscan por su purl en el índice de endoflife.date.
        const productId = r.product ?? (r.purl ? await lifecycle.productForPurl(r.purl) : null);
        if (productId) subjects.push({ productId, version: r.version, runtime: r });
      }

      const products = new Map<string, Awaited<ReturnType<LifecycleSource["product"]>>>();
      let failed = 0;
      await mapLimit([...new Set(subjects.map((s) => s.productId))], 4, async (id) => {
        products.set(
          id,
          await lifecycle.product(id).catch(() => {
            failed++;
            return null;
          }),
        );
      });
      if (failed) sourcesStatus.endOfLife = failed === products.size ? "unavailable" : "partial";
      // Una alerta por producto y ciclo (la de mayor nivel: directa antes que transitiva).
      const best = new Map<string, HealthAlert>();
      const LEVEL = { critical: 3, high: 2, warning: 1, info: 0 } as const;
      for (const s of subjects) {
        const product = products.get(s.productId);
        if (!product) continue;
        const alert = lifecycleAlert({ ...s, product }, now);
        if (!alert) continue;
        const key = `${product.id}@${alert.product!.version}`;
        const prev = best.get(key);
        if (!prev || LEVEL[alert.level] > LEVEL[prev.level]) best.set(key, alert);
      }
      alerts.push(...best.values());
    } catch (e) {
      sourcesStatus.endOfLife = "unavailable";
      warnings.push(`endoflife.date no respondió (${(e as Error).message}): no se revisó el fin de soporte`);
    }
  }

  const metadata = sources.metadata;
  if (metadata) {
    if (sourcesStatus.depsDev === "disabled") sourcesStatus.depsDev = "ok";
    const direct = [
      ...new Map(
        deps
          .filter((d) => d.direct && !d.dev && d.resolved)
          .map((d) => [`${d.ecosystem}|${d.name}|${d.resolved}`, d]),
      ).values(),
    ];
    const checked = direct.slice(0, MAX_METADATA_PACKAGES);
    progress(`Revisando licencias y Scorecard de ${checked.length} dependencias directas`, 96);
    let failed = 0;
    await mapLimit(checked, 6, async (d) => {
      const meta = await metadata.metadata(d.ecosystem, d.name, d.resolved!).catch(() => {
        failed++;
        return null;
      });
      if (meta) alerts.push(...metadataAlerts(d, meta));
    });
    if (failed && sourcesStatus.depsDev === "ok") sourcesStatus.depsDev = "partial";
  }
}
