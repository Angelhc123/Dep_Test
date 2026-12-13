import type { Dependency } from "../domain/types.js";
import { fromPurl } from "../report/purl.js";

/**
 * Importar un SBOM (Fase 9): cualquier proyecto que ya tenga un CycloneDX o SPDX en JSON se
 * puede analizar aunque DepScan no tenga parser para su lenguaje, siempre que cada componente
 * traiga su Package URL y el tipo del purl corresponda a un ecosistema con plugin.
 */

/** bom.json, sbom.json, *.cdx.json, *.cyclonedx.json, *.spdx.json, *.sbom.json. */
export function isSbomFile(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return base === "bom.json" || base === "sbom.json" || /\.(cdx|cyclonedx|spdx|sbom)\.json$/.test(base);
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

interface Entry {
  ref: string;
  purl: string;
  dev: boolean;
}

export interface SbomResult {
  dependencies: Dependency[];
  warnings: string[];
}

export function readSbom(text: string, path: string): SbomResult {
  const doc = JSON.parse(text) as Json;
  const entries: Entry[] = [];
  const children = new Map<string, string[]>();
  let roots: string[] = [];

  if (doc.bomFormat === "CycloneDX") {
    const walk = (list: Json[]) => {
      for (const c of list) {
        const purl = str(c.purl);
        if (purl && c.scope !== "excluded")
          entries.push({ ref: str(c["bom-ref"]) ?? purl, purl, dev: c.scope === "optional" });
        walk(arr(c.components));
      }
    };
    walk(arr(doc.components));
    for (const d of arr(doc.dependencies)) {
      const ref = str(d.ref);
      if (ref)
        children.set(
          ref,
          (Array.isArray(d.dependsOn) ? d.dependsOn : []).filter((x): x is string => typeof x === "string"),
        );
    }
    const rootRef = str(((doc.metadata ?? {}) as Json & { component?: Json }).component?.["bom-ref"]);
    roots = rootRef ? (children.get(rootRef) ?? []) : [];
  } else if (typeof doc.spdxVersion === "string") {
    const described = new Set(
      arr(doc.relationships)
        .filter((r) => r.relationshipType === "DESCRIBES")
        .map((r) => str(r.relatedSpdxElement))
        .filter((x): x is string => Boolean(x)),
    );
    for (const id of arr(doc.documentDescribes ?? []).map(String)) described.add(id);
    const devOf = new Set<string>();
    for (const r of arr(doc.relationships)) {
      const a = str(r.spdxElementId);
      const b = str(r.relatedSpdxElement);
      if (!a || !b) continue;
      if (r.relationshipType === "DEPENDS_ON") children.set(a, [...(children.get(a) ?? []), b]);
      if (r.relationshipType === "DEPENDENCY_OF") children.set(b, [...(children.get(b) ?? []), a]);
      if (r.relationshipType === "DEV_DEPENDENCY_OF") {
        children.set(b, [...(children.get(b) ?? []), a]);
        devOf.add(a);
      }
    }
    for (const p of arr(doc.packages)) {
      const id = str(p.SPDXID);
      if (!id || described.has(id)) continue;
      const purl = arr(p.externalRefs).find((x) => x.referenceType === "purl");
      const loc = str(purl?.referenceLocator);
      if (loc) entries.push({ ref: id, purl: loc, dev: devOf.has(id) });
    }
    roots = [...described].flatMap((id) => children.get(id) ?? []);
  } else {
    return { dependencies: [], warnings: [`${path}: no es un SBOM CycloneDX ni SPDX en JSON`] };
  }

  const direct = new Set(roots);
  const parentOf = new Map<string, string>();
  for (const [from, to] of children) for (const t of to) if (!parentOf.has(t)) parentOf.set(t, from);
  const byRef = new Map(entries.map((e) => [e.ref, e]));
  const unknownTypes = new Map<string, number>();
  const out: Dependency[] = [];
  for (const e of entries) {
    const p = fromPurl(e.purl);
    if (!p) {
      const type = /^pkg:([^/]+)/.exec(e.purl)?.[1] ?? "?";
      unknownTypes.set(type, (unknownTypes.get(type) ?? 0) + 1);
      continue;
    }
    // Sin grafo en el SBOM, todas cuentan como directas.
    const isDirect = direct.size === 0 || direct.has(e.ref);
    const parent = parentOf.get(e.ref);
    const parentPkg = parent ? byRef.get(parent) : undefined;
    const parentName = parentPkg ? fromPurl(parentPkg.purl)?.name : undefined;
    out.push({
      name: p.name,
      ecosystem: p.ecosystem,
      declared: "",
      resolved: p.version ?? null,
      resolution: p.version ? "sbom" : "unknown",
      direct: isDirect,
      dev: e.dev,
      path: isDirect || !parentName ? [p.name] : [parentName, p.name],
      sourceFile: path,
      ...(p.version ? {} : { note: "el SBOM no indica la versión" }),
      ...(!isDirect && parentName ? { requiredBy: { name: parentName, range: "" } } : {}),
    });
  }
  const warnings = [...unknownTypes].map(
    ([type, n]) =>
      `${path}: ${n} componente(s) de tipo purl "${type}" sin ecosistema en DepScan; no se analizan`,
  );
  return { dependencies: out, warnings };
}
