import { parseYaml, yamlMap, yamlString, type YamlMap } from "../formats/yaml.js";
import { walkGraph, type GraphNode, type GraphPackage, type GraphRoot } from "../graph.js";

/**
 * Lockfiles de JavaScript además de package-lock.json: yarn.lock (v1 y Berry),
 * pnpm-lock.yaml (v5, v6 y v9) y bun.lock (texto, Bun ≥ 1.2). Todos se convierten
 * en un grafo y se recorren igual (parsers/graph.ts).
 */
export interface OtherLockInfo {
  format: "yarn-v1" | "yarn-berry" | "pnpm" | "bun";
  packages: GraphPackage[];
  warnings: string[];
}

/** "@scope/pkg@^1.0.0" → ["@scope/pkg", "^1.0.0"]. */
export function splitSpec(spec: string): [string, string] {
  const at = spec.indexOf("@", 1);
  return at === -1 ? [spec, ""] : [spec.slice(0, at), spec.slice(at + 1)];
}

const unq = (s: string) => s.replace(/^"(.*)"$/, "$1");

function finish(
  format: OtherLockInfo["format"],
  roots: GraphRoot[],
  nodes: Map<string, GraphNode>,
  find: (name: string, range: string, from?: string) => string | undefined,
  warnings: string[] = [],
): OtherLockInfo {
  const { packages } = walkGraph(roots, nodes, find);
  const missing = roots.filter((r) => !find(r.name, r.range));
  if (missing.length)
    warnings.push(
      `${missing.length} dependencia(s) del package.json no aparecen en el lockfile (¿lockfile desactualizado?): ${missing
        .slice(0, 5)
        .map((r) => r.name)
        .join(", ")}`,
    );
  return { format, packages, warnings };
}

// ---------- yarn.lock ----------

function parseYarnV1(text: string, roots: GraphRoot[]): OtherLockInfo {
  const nodes = new Map<string, GraphNode>();
  const bySpec = new Map<string, string>();
  let current: GraphNode | null = null;
  let inDeps = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0 && line.endsWith(":")) {
      const specs = line
        .slice(0, -1)
        .split(/,\s*/)
        .map((s) => unq(s.trim()));
      const [name] = splitSpec(specs[0]!);
      const key = specs.join(", ");
      current = { name, version: "", deps: {} };
      nodes.set(key, current);
      for (const s of specs) bySpec.set(s, key);
      inDeps = false;
      continue;
    }
    if (!current) continue;
    if (indent === 2) {
      inDeps = line === "dependencies:" || line === "optionalDependencies:";
      const m = /^version\s+"?([^"]+)"?$/.exec(line);
      if (m) current.version = m[1]!;
    } else if (indent >= 4 && inDeps) {
      const m = /^("?)(.+?)\1\s+"?([^"]*)"?$/.exec(line);
      if (m) current.deps[m[2]!] = m[3]!;
    }
  }
  for (const [k, n] of nodes) if (!n.version) nodes.delete(k);
  return finish("yarn-v1", roots, nodes, (name, range) => bySpec.get(`${name}@${range}`));
}

function parseYarnBerry(text: string, roots: GraphRoot[]): OtherLockInfo {
  const doc = yamlMap(parseYaml(text));
  const nodes = new Map<string, GraphNode>();
  const bySpec = new Map<string, string>();
  for (const [key, value] of Object.entries(doc)) {
    if (key === "__metadata") continue;
    const entry = yamlMap(value);
    const resolution = yamlString(entry.resolution) ?? "";
    // Paquetes locales del propio proyecto (workspaces, enlaces): no están en ningún registro.
    if (/@(workspace|link|portal|file):/.test(resolution)) continue;
    const version = yamlString(entry.version);
    if (!version) continue;
    const specs = key.split(/,\s*/).map((s) => s.trim());
    const [name] = splitSpec(specs[0]!);
    const deps: Record<string, string> = {};
    for (const [d, r] of Object.entries(yamlMap(entry.dependencies))) deps[d] = yamlString(r) ?? "";
    nodes.set(key, { name, version, deps });
    for (const s of specs) {
      const [n, range] = splitSpec(s);
      bySpec.set(`${n}@${range}`, key);
      // "npm:^1.0.0" también se busca como "^1.0.0" (así lo escriben package.json y las dependencias).
      if (range.startsWith("npm:")) bySpec.set(`${n}@${range.slice(4)}`, key);
    }
  }
  return finish("yarn-berry", roots, nodes, (name, range) => bySpec.get(`${name}@${range}`));
}

export function parseYarnLock(text: string, roots: GraphRoot[]): OtherLockInfo {
  return /^__metadata:/m.test(text) ? parseYarnBerry(text, roots) : parseYarnV1(text, roots);
}

// ---------- pnpm-lock.yaml ----------

/** "18.2.0(react@18.2.0)" o "18.2.0_react@18.2.0" → "18.2.0". */
const cleanPnpmVersion = (v: string) => v.replace(/\(.*$/, "").replace(/_.*$/, "");

/** Clave de "packages"/"snapshots" → [nombre, versión con sufijo de peers]. */
function pnpmKey(key: string): [string, string] {
  const k = key.replace(/^\//, "");
  const base = k.replace(/\(.*$/, "");
  const at = base.indexOf("@", 1);
  if (at !== -1) return [base.slice(0, at), k.slice(at + 1)]; // v6/v9: nombre@versión
  const slash = k.lastIndexOf("/"); // v5: nombre/versión
  return [k.slice(0, slash), k.slice(slash + 1)];
}

export function parsePnpmLock(text: string): OtherLockInfo {
  const doc = yamlMap(parseYaml(text));
  const warnings: string[] = [];
  const nodes = new Map<string, GraphNode>();
  const depsOf = (m: YamlMap) => {
    const out: Record<string, string> = {};
    for (const field of ["dependencies", "optionalDependencies"]) {
      for (const [d, v] of Object.entries(yamlMap(m[field]))) out[d] = yamlString(v) ?? "";
    }
    return out;
  };
  const addAll = (section: YamlMap) => {
    for (const [key, value] of Object.entries(section)) {
      const [name, ver] = pnpmKey(key);
      const id = `${name}@${ver}`;
      const prev = nodes.get(id);
      const deps = depsOf(yamlMap(value));
      if (prev) Object.assign(prev.deps, deps);
      else nodes.set(id, { name, version: cleanPnpmVersion(ver), deps });
    }
  };
  addAll(yamlMap(doc.packages));
  addAll(yamlMap(doc.snapshots)); // v9: las dependencias de cada paquete están aquí

  // Raíces: cada "importer" (workspace) o, en v5 sin workspaces, la raíz del documento.
  const importers = Object.keys(yamlMap(doc.importers)).length
    ? Object.values(yamlMap(doc.importers)).map(yamlMap)
    : [doc];
  const roots: GraphRoot[] = [];
  for (const imp of importers) {
    for (const [field, dev] of [
      ["dependencies", false],
      ["optionalDependencies", false],
      ["devDependencies", true],
    ] as const) {
      for (const [name, v] of Object.entries(yamlMap(imp[field]))) {
        const version = yamlString(v) ?? yamlString(yamlMap(v).version) ?? "";
        if (!version || /^(link|file|workspace):/.test(version)) continue;
        roots.push({ name, range: version, dev });
      }
    }
  }
  const find = (name: string, ver: string) => {
    if (nodes.has(`${name}@${ver}`)) return `${name}@${ver}`;
    // Alias "npm:otro@1.0.0" o versión sin el sufijo de peers.
    const alias = /^npm:(.+)$/.exec(ver);
    if (alias) {
      const [n, v] = splitSpec(alias[1]!);
      return nodes.has(`${n}@${v}`) ? `${n}@${v}` : undefined;
    }
    return [...nodes.keys()].find(
      (k) => k.startsWith(`${name}@${ver}(`) || k === `${name}@${cleanPnpmVersion(ver)}`,
    );
  };
  return finish("pnpm", roots, nodes, find, warnings);
}

// ---------- bun.lock ----------

export function parseBunLock(text: string, roots: GraphRoot[]): OtherLockInfo {
  // JSON con comas finales (JSONC): se quitan antes de interpretarlo.
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`bun.lock no es JSON válido: ${(e as Error).message}`);
  }
  const nodes = new Map<string, GraphNode>();
  for (const [key, value] of Object.entries((doc.packages ?? {}) as Record<string, unknown[]>)) {
    if (!Array.isArray(value) || typeof value[0] !== "string") continue;
    const [name, version] = splitSpec(value[0]);
    // Paquetes locales ("workspace:", "link:", "file:") no están en el registro.
    if (!version || /^(workspace|link|file|git|github):/.test(version)) continue;
    const meta = (value.find((v, i) => i > 0 && v && typeof v === "object") ?? {}) as Record<string, unknown>;
    const deps: Record<string, string> = {};
    for (const f of ["dependencies", "optionalDependencies"])
      Object.assign(deps, (meta[f] ?? {}) as Record<string, string>);
    nodes.set(key, { name, version, deps });
  }
  // Resolución como Node: primero anidado bajo el padre ("padre/hijo"), luego hacia arriba.
  const find = (name: string, _range: string, from?: string) => {
    let base = from;
    while (base) {
      if (nodes.has(`${base}/${name}`)) return `${base}/${name}`;
      const cut = base.lastIndexOf("/");
      base = cut === -1 ? undefined : base.slice(0, cut);
    }
    return nodes.has(name) ? name : undefined;
  };
  return finish("bun", roots, nodes, find);
}
