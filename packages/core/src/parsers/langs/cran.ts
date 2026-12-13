import { missingWarning, rootsFromGraph, type Declared, type LockResult } from "../../ecosystems/common.js";
import { walkGraph, type GraphNode } from "../graph.js";

/**
 * R (CRAN): DESCRIPTION (paquete o proyecto) y renv.lock. Solo los paquetes que vienen de
 * un repositorio CRAN (o sus espejos RSPM/P3M) se consultan en el ecosistema CRAN de OSV;
 * los de Bioconductor, GitHub o locales se omiten con un aviso.
 */
const BASE_R = new Set([
  "R",
  "base",
  "compiler",
  "datasets",
  "graphics",
  "grDevices",
  "grid",
  "methods",
  "parallel",
  "splines",
  "stats",
  "stats4",
  "tcltk",
  "tools",
  "utils",
]);

/** Campos del formato DCF (líneas de continuación con sangría). */
export function parseDcf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let key = "";
  for (const line of text.split(/\r?\n/)) {
    if (/^\s/.test(line) && key) out[key] += " " + line.trim();
    else {
      const m = /^([\w.@/-]+):\s*(.*)$/.exec(line);
      if (m) out[(key = m[1]!)] = m[2]!;
    }
  }
  return out;
}

export function readDescription(text: string): Declared[] {
  const f = parseDcf(text);
  const out: Declared[] = [];
  for (const [field, dev] of [
    ["Depends", false],
    ["Imports", false],
    ["LinkingTo", false],
    ["Suggests", true],
  ] as const) {
    for (const item of (f[field] ?? "").split(",")) {
      const m = /^\s*([A-Za-z][\w.]*)\s*(?:\(([^)]*)\))?\s*$/.exec(item);
      if (!m || BASE_R.has(m[1]!)) continue;
      out.push({ name: m[1]!, range: (m[2] ?? "").replace(/\s+/g, " ").trim(), dev });
    }
  }
  return out;
}

interface RenvPackage {
  Package?: string;
  Version?: string;
  Source?: string;
  Repository?: string;
  Requirements?: string[];
}

const isBioc = (p: RenvPackage) => p.Source === "Bioconductor" || /bioc/i.test(p.Repository ?? "");

/** Paquetes de Bioconductor de renv.lock (ecosistema Bioconductor de OSV). Directos: los que nadie pide. */
export function readRenvLockBioc(text: string): LockResult {
  const doc = JSON.parse(text) as { Packages?: Record<string, RenvPackage> };
  const nodes = new Map<string, GraphNode>();
  for (const [key, p] of Object.entries(doc.Packages ?? {})) {
    if (!p.Version || !isBioc(p)) continue;
    const deps: Record<string, string> = {};
    for (const r of p.Requirements ?? []) if (!BASE_R.has(r)) deps[r] = "";
    nodes.set(p.Package ?? key, { name: p.Package ?? key, version: p.Version, deps });
  }
  const { packages } = walkGraph(rootsFromGraph(nodes), nodes, (n) => (nodes.has(n) ? n : undefined));
  return { packages, warnings: [] };
}

export function readRenvLock(text: string, declared: Declared[]): LockResult {
  const doc = JSON.parse(text) as { Packages?: Record<string, RenvPackage> };
  const nodes = new Map<string, GraphNode>();
  let other = 0;
  for (const [key, p] of Object.entries(doc.Packages ?? {})) {
    const name = p.Package ?? key;
    if (!p.Version) continue;
    const fromCran = p.Source === "Repository" && !isBioc(p);
    if (!fromCran) {
      if (!isBioc(p)) other++; // Bioconductor tiene su propio plugin
      continue;
    }
    const deps: Record<string, string> = {};
    for (const r of p.Requirements ?? []) if (!BASE_R.has(r)) deps[r] = "";
    nodes.set(name, { name, version: p.Version, deps });
  }
  const roots = declared.length
    ? declared.map((d) => ({ name: d.name, range: d.range, dev: d.dev }))
    : rootsFromGraph(nodes);
  const { packages } = walkGraph(roots, nodes, (n) => (nodes.has(n) ? n : undefined));
  const warnings = missingWarning(declared, (n) => nodes.has(n));
  if (other)
    warnings.push(`${other} paquete(s) de GitHub u origen local no están en un registro y no se analizan`);
  return { packages, warnings };
}
