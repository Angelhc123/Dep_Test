import { missingWarning, type Declared, type LockResult } from "../../ecosystems/common.js";
import { walkGraph, type GraphNode } from "../graph.js";

/**
 * PHP (Packagist): composer.json y composer.lock. Las "plataformas" (php, ext-*, lib-*,
 * composer-*) no son paquetes de Packagist y se omiten. Nombres en minúsculas.
 */
const isPlatform = (name: string) => !name.includes("/"); // php, ext-json, lib-icu, composer-plugin-api…

interface ComposerJson {
  require?: Record<string, string>;
  "require-dev"?: Record<string, string>;
}

export function readComposerJson(text: string): Declared[] {
  const doc = JSON.parse(text) as ComposerJson;
  const out: Declared[] = [];
  for (const [field, dev] of [
    ["require", false],
    ["require-dev", true],
  ] as const) {
    for (const [raw, range] of Object.entries(doc[field] ?? {})) {
      const name = raw.toLowerCase();
      if (isPlatform(name)) continue;
      const branch = /(^|\s|\|)dev-|\.x-dev/.test(range);
      out.push({ name, range, dev, ...(branch ? { nonRegistry: "rama de desarrollo" } : {}) });
    }
  }
  return out;
}

interface LockPackage {
  name: string;
  version: string;
  require?: Record<string, string>;
}

export function readComposerLock(text: string, declared: Declared[]): LockResult {
  const doc = JSON.parse(text) as { packages?: LockPackage[]; "packages-dev"?: LockPackage[] };
  const nodes = new Map<string, GraphNode>();
  const devOnly = new Set<string>();
  for (const [list, dev] of [
    [doc.packages ?? [], false],
    [doc["packages-dev"] ?? [], true],
  ] as const) {
    for (const p of list) {
      const name = p.name.toLowerCase();
      if (/^dev-|-dev$/.test(p.version)) continue; // rama sin versión publicada
      const deps: Record<string, string> = {};
      for (const [d, r] of Object.entries(p.require ?? {}))
        if (!isPlatform(d.toLowerCase())) deps[d.toLowerCase()] = r;
      nodes.set(name, { name, version: p.version.replace(/^v(?=\d)/, ""), deps });
      if (dev) devOnly.add(name);
    }
  }
  const roots = declared.length
    ? declared.map((d) => ({ name: d.name, range: d.range, dev: d.dev }))
    : [...nodes.keys()].map((name) => ({ name, range: "", dev: devOnly.has(name) }));
  const find = (name: string) => (nodes.has(name.toLowerCase()) ? name.toLowerCase() : undefined);
  const { packages } = walkGraph(roots, nodes, find);
  return { packages, warnings: missingWarning(declared, (n) => nodes.has(n)) };
}
