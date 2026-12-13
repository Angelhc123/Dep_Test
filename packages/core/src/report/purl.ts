import type { Dependency, Ecosystem } from "../domain/types.js";
import { ecosystemPlugin, ecosystemPlugins } from "../ecosystems/index.js";

/**
 * Package URL (https://github.com/package-url/purl-spec) de una dependencia, para los SBOM
 * (CycloneDX, SPDX), SARIF y VEX. Cada segmento del nombre va codificado ("@" → "%40").
 */
export function packageUrl(
  dep: Pick<Dependency, "ecosystem" | "name"> & { resolved?: string | null },
): string {
  const type = ecosystemPlugin(dep.ecosystem).purlType;
  let name = dep.name;
  if (dep.ecosystem === "Maven") name = name.replace(":", "/");
  // purl-spec: los nombres de PyPI van en minúsculas y con "-" en lugar de "_" o ".".
  if (dep.ecosystem === "PyPI") name = name.toLowerCase().replace(/[-_.]+/g, "-");
  const path = name
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `pkg:${type}/${path}${dep.resolved ? `@${encodeURIComponent(dep.resolved)}` : ""}`;
}

export interface ParsedPurl {
  type: string;
  namespace?: string;
  name: string;
  version?: string;
}

/** "pkg:maven/org.a/b@1.0?type=jar#x" → { type: "maven", namespace: "org.a", name: "b", version: "1.0" }. */
export function parsePurl(purl: string): ParsedPurl | null {
  const m = /^pkg:([a-zA-Z][\w.+-]*)\/([^?#]+?)(?:@([^?#]+))?(?:[?#].*)?$/.exec(purl.trim());
  if (!m) return null;
  const segments = m[2]!.split("/").filter(Boolean).map(decodeURIComponent);
  const name = segments.pop();
  if (!name) return null;
  return {
    type: m[1]!.toLowerCase(),
    ...(segments.length ? { namespace: segments.join("/") } : {}),
    name,
    ...(m[3] ? { version: decodeURIComponent(m[3]) } : {}),
  };
}

/** Ecosistema y nombre en DepScan de un purl; null si el tipo no tiene plugin. */
export function fromPurl(purl: string): { ecosystem: Ecosystem; name: string; version?: string } | null {
  const p = parsePurl(purl);
  if (!p) return null;
  const plugin = ecosystemPlugins().find((x) => x.purlType === p.type);
  if (!plugin) return null;
  const name =
    plugin.id === "Maven" && p.namespace
      ? `${p.namespace}:${p.name}`
      : p.namespace
        ? `${p.namespace}/${p.name}`
        : p.name;
  return { ecosystem: plugin.id, name, ...(p.version ? { version: p.version } : {}) };
}
