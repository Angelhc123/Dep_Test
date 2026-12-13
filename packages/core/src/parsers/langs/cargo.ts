import type { Declared, LockResult } from "../../ecosystems/common.js";
import { parseToml, tomlArray, tomlString, tomlTable, type TomlTable } from "../formats/toml.js";
import { walkGraph, type GraphNode, type GraphRoot } from "../graph.js";

/**
 * Rust (crates.io): Cargo.toml y Cargo.lock. Los paquetes sin "source" en el lock son los
 * del propio proyecto (o del workspace): sus dependencias son las directas.
 */
export function readCargoToml(text: string): Declared[] {
  const doc = parseToml(text);
  const out: Declared[] = [];
  const add = (table: TomlTable, dev: boolean) => {
    for (const [key, v] of Object.entries(table)) {
      const spec = tomlTable(v);
      const name = tomlString(spec.package) ?? key; // dependencia renombrada
      const local =
        spec.git !== undefined ? "repositorio git" : spec.path !== undefined ? "ruta local" : undefined;
      const range = typeof v === "string" ? v : (tomlString(spec.version) ?? "");
      out.push({ name, range, dev, ...(local && !range ? { nonRegistry: local } : {}) });
    }
  };
  const sections = (t: TomlTable) => {
    add(tomlTable(t.dependencies), false);
    add(tomlTable(t["build-dependencies"]), false);
    add(tomlTable(t["dev-dependencies"]), true);
  };
  sections(doc);
  for (const target of Object.values(tomlTable(doc.target))) sections(tomlTable(target));
  add(tomlTable(tomlTable(doc.workspace).dependencies), false);
  const byName = new Map<string, Declared>();
  for (const d of out) if (!byName.has(d.name) || !d.dev) byName.set(d.name, d);
  return [...byName.values()];
}

export function readCargoLock(text: string, declared: Declared[]): LockResult {
  const nodes = new Map<string, GraphNode>();
  const byName = new Map<string, string[]>();
  const memberDeps: string[] = [];
  for (const p of tomlArray(parseToml(text).package).map(tomlTable)) {
    const name = tomlString(p.name);
    const version = tomlString(p.version);
    if (!name || !version) continue;
    const deps = tomlArray(p.dependencies).filter((d): d is string => typeof d === "string");
    const source = tomlString(p.source);
    if (!source) {
      memberDeps.push(...deps); // paquete del propio proyecto
      continue;
    }
    if (!source.startsWith("registry+")) continue; // git: no está en crates.io
    const key = `${name}@${version}`;
    // Cada arista es "nombre" o "nombre versión [(fuente)]": se guarda nombre → versión.
    const depMap: Record<string, string> = {};
    for (const d of deps) {
      const [n, v] = d.split(" ");
      depMap[n!] = v ?? "";
    }
    nodes.set(key, { name, version, deps: depMap });
    byName.set(name, [...(byName.get(name) ?? []), key]);
  }
  const find = (name: string, version: string) => {
    const keys = byName.get(name) ?? [];
    if (version && keys.includes(`${name}@${version}`)) return `${name}@${version}`;
    return keys.length === 1 ? keys[0] : version ? undefined : keys.at(-1);
  };
  const dev = new Set(declared.filter((d) => d.dev).map((d) => d.name));
  const prod = new Set(declared.filter((d) => !d.dev).map((d) => d.name));
  const roots: GraphRoot[] = memberDeps.map((d) => {
    const [name, version] = d.split(" ");
    return { name: name!, range: version ?? "", dev: dev.has(name!) && !prod.has(name!) };
  });
  return { packages: walkGraph(roots, nodes, find).packages, warnings: [] };
}
