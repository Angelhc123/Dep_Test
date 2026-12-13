import { missingWarning, type Declared, type LockResult } from "../../ecosystems/common.js";
import { walkGraph, type GraphNode } from "../graph.js";

/**
 * Elixir / Erlang (Hex): mix.exs y mix.lock. mix.lock es un mapa de Elixir:
 *   "plug": {:hex, :plug, "1.14.0", "hash", [:mix], [{:mime, "~> 1.0", [hex: :mime, …]}], "hexpm", "hash"},
 * La clave es el nombre de la app; el segundo átomo, el nombre del paquete en Hex.
 */
export function readMixExs(text: string): Declared[] {
  const out: Declared[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\{\s*:(\w+)\s*,([^{}]*(?:\[[^\]]*\][^{}]*)*)\}/g)) {
    const name = m[1]!;
    const rest = m[2]!;
    const range = /^\s*"([^"]+)"/.exec(rest)?.[1];
    const local = /\b(git|github|path|in_umbrella):/.test(rest) ? "repositorio git o ruta local" : undefined;
    if (!range && !local) continue; // no es una dependencia (otra tupla del archivo)
    if (seen.has(name)) continue;
    seen.add(name);
    const only = /only:\s*(\[[^\]]*\]|:\w+)/.exec(rest)?.[1] ?? "";
    const dev = only !== "" && !/:prod\b/.test(only);
    out.push({ name, range: range ?? "", dev, ...(local ? { nonRegistry: local } : {}) });
  }
  return out;
}

export function readMixLock(text: string, declared: Declared[]): LockResult {
  const nodes = new Map<string, GraphNode>();
  const re =
    /^\s*"([^"]+)":\s*\{:hex,\s*:"?([\w-]+)"?,\s*"([^"]+)",\s*"[^"]*",\s*\[[^\]]*\],\s*\[(.*)\],\s*"[^"]*"/;
  for (const line of text.split(/\r?\n/)) {
    const m = re.exec(line);
    if (!m) continue; // {:git, …} o {:path, …}: no están en Hex
    const deps: Record<string, string> = {};
    for (const d of m[4]!.matchAll(/\{:(\w+),\s*"([^"]*)",\s*\[([^\]]*)\]\}/g)) {
      if (/optional:\s*true/.test(d[3]!)) continue;
      deps[d[1]!] = d[2]!;
    }
    // Clave del grafo: nombre de la app (así se refieren las dependencias); nombre del paquete: el de Hex.
    nodes.set(m[1]!, { name: m[2]!, version: m[3]!, deps });
  }
  const roots = declared.length
    ? declared.map((d) => ({ name: d.name, range: d.range, dev: d.dev }))
    : rootsByKey(nodes);
  const { packages } = walkGraph(roots, nodes, (n) => (nodes.has(n) ? n : undefined));
  return { packages, warnings: missingWarning(declared, (n) => nodes.has(n)) };
}

function rootsByKey(nodes: Map<string, GraphNode>) {
  const required = new Set<string>();
  for (const n of nodes.values()) for (const d of Object.keys(n.deps)) required.add(d);
  return [...nodes.keys()].filter((k) => !required.has(k)).map((name) => ({ name, range: "", dev: false }));
}
