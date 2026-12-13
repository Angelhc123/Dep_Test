import type { Dependency, ScanReport, Vulnerability } from "../domain/types.js";
import { packageUrl } from "./purl.js";

/**
 * SBOM y VEX de salida (Fase 9): CycloneDX 1.6 (con vulnerabilidades y su análisis VEX),
 * SPDX 2.3 y una plantilla OpenVEX 0.2 con los hallazgos actuales para que el equipo marque
 * lo que no le afecta y la guarde como `.depscan-vex.json`.
 */

export interface SbomOptions {
  /** Para pruebas: UUID fijo y fecha fija. */
  uuid?: string;
  timestamp?: string;
}

const uuidOf = (o: SbomOptions) => o.uuid ?? globalThis.crypto.randomUUID();
const tsOf = (o: SbomOptions, r: ScanReport) => o.timestamp ?? r.scannedAt;

/** Una entrada por purl con versión (la misma dependencia puede aparecer en varios manifiestos). */
function uniqueDeps(r: ScanReport): { dep: Dependency; ref: string }[] {
  const out = new Map<string, { dep: Dependency; ref: string }>();
  for (const dep of r.dependencies) {
    const ref = packageUrl(dep);
    const prev = out.get(ref);
    // Producción y directa ganan a desarrollo y transitiva.
    if (!prev || (prev.dep.dev && !dep.dev) || (!prev.dep.direct && dep.direct)) out.set(ref, { dep, ref });
  }
  return [...out.values()];
}

/** Aristas padre → hijo: la raíz pide las directas; cada transitiva la pide su `requiredBy`. */
function edges(deps: { dep: Dependency; ref: string }[], root: string): Map<string, Set<string>> {
  const byName = new Map<string, string>();
  for (const { dep, ref } of deps) {
    const k = `${dep.ecosystem}|${dep.name}`;
    if (!byName.has(k) || dep.direct) byName.set(k, ref);
  }
  const out = new Map<string, Set<string>>([[root, new Set()]]);
  const add = (from: string, to: string) => {
    if (from === to) return;
    if (!out.has(from)) out.set(from, new Set());
    out.get(from)!.add(to);
  };
  for (const { dep, ref } of deps) {
    if (dep.direct) add(root, ref);
    else if (dep.requiredBy) {
      const parent = byName.get(`${dep.ecosystem}|${dep.requiredBy.name}`);
      if (parent) add(parent, ref);
    } else add(root, ref);
  }
  return out;
}

const CVSS_METHOD = (vector?: string) =>
  !vector
    ? "other"
    : vector.startsWith("CVSS:4")
      ? "CVSSv4"
      : vector.startsWith("CVSS:3.1")
        ? "CVSSv31"
        : vector.startsWith("CVSS:3")
          ? "CVSSv3"
          : /^AV:/.test(vector)
            ? "CVSSv2"
            : "other";

const sourceOf = (id: string) =>
  id.startsWith("CVE-")
    ? { name: "NVD", url: `https://nvd.nist.gov/vuln/detail/${id}` }
    : id.startsWith("GHSA-")
      ? { name: "GitHub", url: `https://github.com/advisories/${id}` }
      : { name: "OSV", url: `https://osv.dev/vulnerability/${id}` };

/** Justificaciones de OpenVEX → CycloneDX. */
const CDX_JUSTIFICATION: Record<string, string> = {
  component_not_present: "code_not_present",
  vulnerable_code_not_present: "code_not_present",
  vulnerable_code_not_in_execute_path: "code_not_reachable",
  vulnerable_code_cannot_be_controlled_by_adversary: "protected_by_mitigating_control",
  inline_mitigations_already_exist: "protected_by_mitigating_control",
};

export function renderCycloneDx(r: ScanReport, o: SbomOptions = {}): string {
  const deps = uniqueDeps(r);
  const root = `depscan:${r.target.name}`;
  const graph = edges(deps, root);
  const refOf = new Map(deps.map(({ dep, ref }) => [`${dep.ecosystem}|${dep.name}|${dep.resolved}`, ref]));
  // Una entrada por falla, con todos los componentes que afecta.
  const vulns = new Map<string, { v: Vulnerability; affects: Set<string>; recommendation?: string }>();
  for (const f of r.findings) {
    const ref = refOf.get(`${f.dependency.ecosystem}|${f.dependency.name}|${f.dependency.resolved}`);
    for (const v of f.vulnerabilities) {
      const e = vulns.get(v.id) ?? { v, affects: new Set<string>() };
      if (ref) e.affects.add(ref);
      const fix = f.remediation?.recommended ?? f.minSafeVersion;
      if (fix && !e.recommendation) e.recommendation = `Actualizar ${f.dependency.name} a ${fix}`;
      vulns.set(v.id, e);
    }
  }
  const bom = {
    $schema: "http://cyclonedx.org/schema/bom-1.6.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${uuidOf(o)}`,
    version: 1,
    metadata: {
      timestamp: tsOf(o, r),
      tools: { components: [{ type: "application", name: "DepScan", version: r.scannerVersion }] },
      component: { type: "application", "bom-ref": root, name: r.target.name },
    },
    components: deps.map(({ dep, ref }) => ({
      type: "library",
      "bom-ref": ref,
      name: dep.name,
      ...(dep.resolved ? { version: dep.resolved } : {}),
      purl: ref,
      scope: dep.dev ? "optional" : "required",
      properties: [
        { name: "depscan:ecosystem", value: dep.ecosystem },
        { name: "depscan:direct", value: String(dep.direct) },
        { name: "depscan:resolution", value: dep.resolution },
        { name: "depscan:manifest", value: dep.sourceFile },
      ],
    })),
    dependencies: [...graph.entries()].map(([ref, to]) => ({ ref, dependsOn: [...to] })),
    vulnerabilities: [
      ...[...vulns.values()].map(({ v, affects, recommendation }) => ({
        "bom-ref": `vuln:${v.id}`,
        id: v.id,
        source: sourceOf(v.id),
        references: v.aliases.filter((a) => a !== v.id).map((a) => ({ id: a, source: sourceOf(a) })),
        ratings: [
          {
            ...(typeof v.cvss === "number" ? { score: v.cvss } : {}),
            severity: v.severity,
            method: CVSS_METHOD(v.cvssVector),
            ...(v.cvssVector ? { vector: v.cvssVector } : {}),
          },
        ],
        ...(v.cwes?.length
          ? { cwes: v.cwes.map((c) => Number(c.replace(/^CWE-/, ""))).filter((n) => Number.isInteger(n)) }
          : {}),
        description: v.summary || v.id,
        ...(recommendation ? { recommendation } : {}),
        advisories: v.references.slice(0, 10).map((url) => ({ url })),
        ...(v.published ? { published: v.published } : {}),
        affects: [...affects].map((ref) => ({ ref })),
        analysis: { state: "exploitable" },
      })),
      // Las suprimidas por VEX se conservan con su análisis.
      ...(r.suppressed ?? []).map((s) => {
        const ref = refOf.get(`${s.dependency.ecosystem}|${s.dependency.name}|${s.dependency.version}`);
        return {
          "bom-ref": `vuln:${s.id}:${ref ?? s.dependency.name}`,
          id: s.id,
          source: sourceOf(s.id),
          affects: ref ? [{ ref }] : [],
          analysis: {
            state: s.status === "fixed" ? "resolved" : "not_affected",
            ...(s.justification && CDX_JUSTIFICATION[s.justification]
              ? { justification: CDX_JUSTIFICATION[s.justification] }
              : {}),
            detail: [s.impact, `Declarado en ${s.source}`].filter(Boolean).join(". "),
          },
        };
      }),
    ],
  };
  return JSON.stringify(bom, null, 2);
}

const spdxId = (i: number) => `SPDXRef-Package-${i}`;

export function renderSpdx(r: ScanReport, o: SbomOptions = {}): string {
  const deps = uniqueDeps(r);
  const ids = new Map(deps.map(({ ref }, i) => [ref, spdxId(i + 1)]));
  const rootId = "SPDXRef-Package-0";
  const graph = edges(deps, "root");
  const devRefs = new Set(deps.filter(({ dep }) => dep.dev).map(({ ref }) => ref));
  const relationships = [
    { spdxElementId: "SPDXRef-DOCUMENT", relationshipType: "DESCRIBES", relatedSpdxElement: rootId },
    ...[...graph.entries()].flatMap(([from, to]) =>
      [...to].map((child) => {
        const parent = from === "root" ? rootId : ids.get(from)!;
        // En SPDX las de desarrollo se expresan al revés: el hijo es DEV_DEPENDENCY_OF del padre.
        return devRefs.has(child) && from === "root"
          ? {
              spdxElementId: ids.get(child)!,
              relationshipType: "DEV_DEPENDENCY_OF",
              relatedSpdxElement: parent,
            }
          : { spdxElementId: parent, relationshipType: "DEPENDS_ON", relatedSpdxElement: ids.get(child)! };
      }),
    ),
  ];
  const doc = {
    spdxVersion: "SPDX-2.3",
    dataLicense: "CC0-1.0",
    SPDXID: "SPDXRef-DOCUMENT",
    name: `${r.target.name} (DepScan)`,
    documentNamespace: `https://spdx.org/spdxdocs/depscan-${encodeURIComponent(r.target.name)}-${uuidOf(o)}`,
    creationInfo: {
      created: tsOf(o, r).replace(/\.\d+Z$/, "Z"),
      creators: [`Tool: DepScan-${r.scannerVersion}`],
    },
    packages: [
      {
        SPDXID: rootId,
        name: r.target.name,
        downloadLocation: "NOASSERTION",
        filesAnalyzed: false,
        primaryPackagePurpose: "APPLICATION",
      },
      ...deps.map(({ dep, ref }) => ({
        SPDXID: ids.get(ref)!,
        name: dep.name,
        ...(dep.resolved ? { versionInfo: dep.resolved } : {}),
        downloadLocation: "NOASSERTION",
        filesAnalyzed: false,
        licenseConcluded: "NOASSERTION",
        licenseDeclared: "NOASSERTION",
        copyrightText: "NOASSERTION",
        externalRefs: [
          { referenceCategory: "PACKAGE-MANAGER", referenceType: "purl", referenceLocator: ref },
        ],
        primaryPackagePurpose: "LIBRARY",
      })),
    ],
    relationships,
  };
  return JSON.stringify(doc, null, 2);
}

/**
 * Plantilla OpenVEX: una declaración por falla y paquete, en `under_investigation`. El equipo
 * cambia el estado a `not_affected` (con `justification`) o `fixed`, la guarda como
 * `.depscan-vex.json` y DepScan la respeta en los escaneos siguientes. Las ya suprimidas
 * se incluyen con su estado.
 */
export function renderOpenVex(r: ScanReport, o: SbomOptions = {}): string {
  const statements = [
    ...r.findings.flatMap((f) =>
      f.vulnerabilities.map((v) => ({
        vulnerability: {
          name: v.id,
          ...(v.aliases.length > 1 ? { aliases: v.aliases.filter((a) => a !== v.id) } : {}),
        },
        products: [{ "@id": packageUrl(f.dependency) }],
        status: "under_investigation",
      })),
    ),
    ...(r.suppressed ?? []).map((s) => ({
      vulnerability: { name: s.id },
      products: [{ "@id": packageUrl({ ...s.dependency, resolved: s.dependency.version }) }],
      status: s.status,
      ...(s.justification ? { justification: s.justification } : {}),
      ...(s.impact ? { impact_statement: s.impact } : {}),
    })),
  ];
  return JSON.stringify(
    {
      "@context": "https://openvex.dev/ns/v0.2.0",
      "@id": `https://openvex.dev/docs/depscan/${uuidOf(o)}`,
      author: "DepScan",
      timestamp: tsOf(o, r),
      version: 1,
      statements,
    },
    null,
    2,
  );
}
