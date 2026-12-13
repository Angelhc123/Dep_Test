import type { Dependency, SuppressedVuln, Vulnerability } from "../domain/types.js";
import { packageUrl, parsePurl } from "../report/purl.js";

/**
 * VEX (Vulnerability Exploitability eXchange): el equipo declara que una falla "no le afecta"
 * (o que ya está corregida) en un producto, con su justificación. DepScan lee esas
 * declaraciones del propio proyecto y las respeta en los escaneos siguientes: la falla sale de
 * los hallazgos y queda registrada en `report.suppressed`, nunca se oculta sin dejar rastro.
 * Formatos: OpenVEX 0.2 y la sección `vulnerabilities[].analysis` de CycloneDX.
 */

export type VexStatus = "not_affected" | "fixed" | "affected" | "under_investigation";

export interface VexStatement {
  /** ID de la falla (CVE, GHSA…) y sus alias. */
  vulnerability: string;
  aliases: string[];
  /** Package URLs; sin "@versión" aplican a cualquier versión. */
  products: string[];
  status: VexStatus;
  justification?: string;
  impact?: string;
  /** Archivo del que salió. */
  source: string;
}

/** `.depscan-vex.json`, `*.openvex.json`, `*.vex.json`. */
export function isVexFile(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return base === ".depscan-vex.json" || /\.(openvex|vex)\.json$/.test(base);
}

/** Estados de CycloneDX → OpenVEX. */
const CDX_STATE: Record<string, VexStatus> = {
  not_affected: "not_affected",
  false_positive: "not_affected",
  resolved: "fixed",
  resolved_with_pedigree: "fixed",
  exploitable: "affected",
  in_triage: "under_investigation",
};

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function parseVex(text: string, source: string): VexStatement[] {
  const doc = JSON.parse(text) as Json;
  const out: VexStatement[] = [];
  if (Array.isArray(doc.statements)) {
    // OpenVEX
    for (const raw of doc.statements as Json[]) {
      const v = raw.vulnerability;
      const id = typeof v === "string" ? v : str((v as Json | undefined)?.name);
      const status = str(raw.status) as VexStatus | undefined;
      if (!id || !status) continue;
      out.push({
        vulnerability: id,
        aliases:
          typeof v === "object" && v
            ? arr((v as Json).aliases).filter((a): a is string => typeof a === "string")
            : [],
        products: arr(raw.products)
          .map((p) => (typeof p === "string" ? p : str((p as Json)["@id"])))
          .filter((p): p is string => Boolean(p)),
        status,
        ...(str(raw.justification) ? { justification: str(raw.justification) } : {}),
        ...(str(raw.impact_statement) ? { impact: str(raw.impact_statement) } : {}),
        source,
      });
    }
  } else if (doc.bomFormat === "CycloneDX") {
    const refs = new Map<string, string>();
    const walk = (components: unknown[]) => {
      for (const c of components as Json[]) {
        const ref = str(c["bom-ref"]);
        const purl = str(c.purl);
        if (ref && purl) refs.set(ref, purl);
        walk(arr(c.components));
      }
    };
    walk(arr(doc.components));
    for (const raw of arr(doc.vulnerabilities) as Json[]) {
      const analysis = (raw.analysis ?? {}) as Json;
      const status = CDX_STATE[str(analysis.state) ?? ""];
      const id = str(raw.id);
      if (!id || !status) continue;
      out.push({
        vulnerability: id,
        aliases: arr(raw.references)
          .map((r) => str((r as Json).id))
          .filter((r): r is string => Boolean(r)),
        products: arr(raw.affects)
          .map((a) => str((a as Json).ref))
          .filter((r): r is string => Boolean(r))
          .map((r) => refs.get(r) ?? r),
        status,
        ...(str(analysis.justification) ? { justification: str(analysis.justification) } : {}),
        ...(str(analysis.detail) ? { impact: str(analysis.detail) } : {}),
        source,
      });
    }
  }
  return out;
}

/** ¿El purl del producto cubre esta dependencia? Sin versión, cualquier versión. */
function productMatches(product: string, dep: Dependency): boolean {
  const p = parsePurl(product);
  const d = parsePurl(packageUrl(dep));
  if (!p || !d) return false;
  const same = (a?: string, b?: string) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
  return (
    same(p.type, d.type) &&
    same(p.namespace, d.namespace) &&
    same(p.name, d.name) &&
    (!p.version || p.version === dep.resolved)
  );
}

/** Declaración que suprime esta falla en esta dependencia (estado not_affected o fixed), si la hay. */
export function vexFor(
  dep: Dependency,
  vuln: Pick<Vulnerability, "id" | "aliases">,
  statements: VexStatement[],
): VexStatement | undefined {
  const ids = new Set([vuln.id, ...vuln.aliases].map((x) => x.toUpperCase()));
  return statements.find(
    (s) =>
      (s.status === "not_affected" || s.status === "fixed") &&
      [s.vulnerability, ...s.aliases].some((x) => ids.has(x.toUpperCase())) &&
      s.products.some((p) => productMatches(p, dep)),
  );
}

export function suppressedEntry(dep: Dependency, vulnId: string, s: VexStatement): SuppressedVuln {
  return {
    dependency: { name: dep.name, ecosystem: dep.ecosystem, version: dep.resolved },
    id: vulnId,
    status: s.status as "not_affected" | "fixed",
    ...(s.justification ? { justification: s.justification } : {}),
    ...(s.impact ? { impact: s.impact } : {}),
    source: s.source,
  };
}
