import { missingWarning, rootsFromGraph, type Declared, type LockResult } from "../../ecosystems/common.js";
import { parseToml, tomlArray, tomlString, tomlTable, type TomlValue } from "../formats/toml.js";
import { walkGraph, type GraphNode } from "../graph.js";

/**
 * Julia: Project.toml ([deps], [extras] para pruebas y [compat] con los rangos) y
 * Manifest.toml (formato 1 y 2). Las bibliotecas estándar no tienen versión y se omiten.
 */
export function readProjectToml(text: string): Declared[] {
  const doc = parseToml(text);
  const compat = tomlTable(doc.compat);
  const range = (n: string) => tomlString(compat[n]) ?? "";
  const out: Declared[] = Object.keys(tomlTable(doc.deps)).map((name) => ({
    name,
    range: range(name),
    dev: false,
  }));
  for (const name of Object.keys(tomlTable(doc.extras)))
    if (!out.some((d) => d.name === name)) out.push({ name, range: range(name), dev: true });
  return out;
}

export function readManifestToml(text: string, declared: Declared[]): LockResult {
  const doc = parseToml(text);
  // Formato 2: [[deps.Nombre]]; formato 1: [[Nombre]] en la raíz.
  const entries = tomlString(doc.manifest_format) ? tomlTable(doc.deps) : doc;
  const nodes = new Map<string, GraphNode>();
  for (const [name, list] of Object.entries(entries)) {
    if (!Array.isArray(list)) continue;
    const p = tomlTable(list[0] as TomlValue);
    const version = tomlString(p.version);
    if (!version) continue; // biblioteca estándar
    const raw = p.deps;
    const depNames = Array.isArray(raw)
      ? tomlArray(raw).filter((d): d is string => typeof d === "string")
      : Object.keys(tomlTable(raw));
    const deps: Record<string, string> = {};
    for (const d of depNames) deps[d] = "";
    nodes.set(name, { name, version, deps });
  }
  const roots = declared.length
    ? declared.map((d) => ({ name: d.name, range: d.range, dev: d.dev }))
    : rootsFromGraph(nodes);
  const { packages } = walkGraph(roots, nodes, (n) => (nodes.has(n) ? n : undefined));
  // Las bibliotecas estándar declaradas en [deps] (Dates, LinearAlgebra…) no aparecen con versión: no es un error.
  const stdlib = new Set(Object.keys(entries).filter((n) => !nodes.has(n)));
  return { packages, warnings: missingWarning(declared, (n) => nodes.has(n) || stdlib.has(n)) };
}
