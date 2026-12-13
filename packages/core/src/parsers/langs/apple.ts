import { flatPackages, missingWarning, type Declared, type LockResult } from "../../ecosystems/common.js";
import { parseYaml, yamlMap, yamlString, type YamlValue } from "../formats/yaml.js";
import { walkGraph, type GraphNode } from "../graph.js";

/**
 * iOS / macOS: Swift Package Manager (ecosistema SwiftURL de OSV, nombre = URL del repo sin
 * esquema ni ".git") y CocoaPods (no está en OSV: se consulta en OSS Index).
 */

/** "https://github.com/Apple/swift-nio.git" o "git@github.com:apple/swift-nio.git" → "github.com/Apple/swift-nio". */
export function swiftName(url: string): string {
  return url
    .trim()
    .replace(/^git@([^:]+):/, "$1/")
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
}

export function readPackageSwift(text: string): Declared[] {
  const out: Declared[] = [];
  for (const m of text.matchAll(/\.package\s*\(([^)]*)\)/g)) {
    const args = m[1]!;
    const url = /url:\s*"([^"]+)"/.exec(args)?.[1];
    if (!url) continue; // .package(path: "...") es local
    const from = /from:\s*"([^"]+)"/.exec(args)?.[1];
    const exact = /exact:\s*"([^"]+)"/.exec(args)?.[1] ?? /\.exact\(\s*"([^"]+)"/.exec(args)?.[1];
    const range = /"([^"]+)"\s*\.\.<\s*"([^"]+)"/.exec(args);
    const branch = /(branch|revision):/.test(args);
    out.push({
      name: swiftName(url),
      range: exact ?? (from ? `^${from}` : range ? `>=${range[1]} <${range[2]}` : ""),
      dev: false,
      ...(branch ? { nonRegistry: "rama o commit de git" } : {}),
    });
  }
  return out;
}

interface Pin {
  identity?: string;
  package?: string;
  location?: string;
  repositoryURL?: string;
  state?: { version?: string | null; revision?: string; branch?: string | null };
}

export function readPackageResolved(text: string, declared: Declared[]): LockResult {
  const doc = JSON.parse(text) as { pins?: Pin[]; object?: { pins?: Pin[] } };
  const pins = doc.pins ?? doc.object?.pins ?? [];
  const list: { name: string; version: string }[] = [];
  let unversioned = 0;
  for (const p of pins) {
    const url = p.location ?? p.repositoryURL;
    if (!url) continue;
    const version = p.state?.version;
    if (!version) {
      unversioned++; // fijado a una rama o un commit
      continue;
    }
    list.push({ name: swiftName(url), version });
  }
  const norm = (n: string) => n.toLowerCase();
  const warnings = missingWarning(declared, (n) => list.some((p) => norm(p.name) === norm(n)));
  if (unversioned)
    warnings.push(
      `${unversioned} paquete(s) fijados a una rama o commit no se pueden comparar con versiones`,
    );
  return { packages: flatPackages(list, declared, norm), warnings };
}

// ---------- CocoaPods ----------

/** "FirebaseCore (10.3.0)" → ["FirebaseCore", "10.3.0"]; las subespecificaciones ("Firebase/Core") van a su pod raíz. */
function podEntry(s: string): [string, string] {
  const m = /^\s*([^\s(]+)\s*(?:\(([^)]*)\))?/.exec(s);
  return [(m?.[1] ?? s).split("/")[0]!, (m?.[2] ?? "").trim()];
}

export function readPodfileLock(text: string): LockResult {
  const doc = yamlMap(parseYaml(text));
  const nodes = new Map<string, GraphNode>();
  const addNode = (entry: string, deps: YamlValue[]) => {
    const [name, version] = podEntry(entry);
    const node = nodes.get(name) ?? { name, version, deps: {} };
    for (const d of deps) {
      const s = yamlString(d);
      if (!s) continue;
      const [dep, range] = podEntry(s);
      if (dep !== name) node.deps[dep] = range;
    }
    nodes.set(name, node);
  };
  for (const item of Array.isArray(doc.PODS) ? doc.PODS : []) {
    if (typeof item === "string") addNode(item, []);
    else for (const [k, v] of Object.entries(yamlMap(item))) addNode(k, Array.isArray(v) ? v : []);
  }
  // Pods de git o de una ruta local (EXTERNAL SOURCES) no están en trunk.
  for (const name of Object.keys(yamlMap(doc["EXTERNAL SOURCES"]))) nodes.delete(name.split("/")[0]!);
  const roots = (Array.isArray(doc.DEPENDENCIES) ? doc.DEPENDENCIES : [])
    .map((d) => yamlString(d))
    .filter((d): d is string => Boolean(d))
    .map((d) => {
      const [name, range] = podEntry(d);
      return { name, range, dev: false };
    });
  const { packages } = walkGraph(roots, nodes, (n) => (nodes.has(n) ? n : undefined));
  return { packages, warnings: [] };
}
