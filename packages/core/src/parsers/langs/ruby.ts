import { missingWarning, type Declared, type LockResult } from "../../ecosystems/common.js";
import { walkGraph, type GraphNode } from "../graph.js";

/**
 * Ruby (RubyGems): Gemfile y Gemfile.lock. Del Gemfile se leen las gemas y si solo están en
 * los grupos :development / :test; del lock, la sección GEM (las de GIT y PATH no están en
 * rubygems.org) y DEPENDENCIES (las directas).
 */
const DEV_GROUPS = /:(development|test)\b|["'](development|test)["']/;

export function readGemfile(text: string): Declared[] {
  const out = new Map<string, Declared>();
  const groupStack: boolean[] = []; // por cada bloque abierto: ¿es de desarrollo?
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    if (/^group\b.*\bdo\s*(\|.*\|)?$/.test(line)) {
      groupStack.push(DEV_GROUPS.test(line) && !/:(default|production)\b/.test(line));
      continue;
    }
    if (/\bdo\s*(\|.*\|)?$/.test(line)) {
      groupStack.push(groupStack.at(-1) ?? false); // platforms/source … do
      continue;
    }
    if (line === "end") {
      groupStack.pop();
      continue;
    }
    const m = /^gem\s+["']([^"']+)["']\s*(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1]!;
    const rest = m[2]!;
    const ranges = [...rest.matchAll(/["']([~><=!]*\s*\d[^"']*)["']/g)].map((r) => r[1]!.trim());
    const dev = (groupStack.at(-1) ?? false) || (DEV_GROUPS.test(rest) && /group/.test(rest));
    const local = /\b(git|github|path):/.test(rest) ? "repositorio git o ruta local" : undefined;
    const prev = out.get(name);
    if (prev && !prev.dev) continue;
    out.set(name, { name, range: ranges.join(", "), dev, ...(local ? { nonRegistry: local } : {}) });
  }
  return [...out.values()];
}

/** "nokogiri (1.13.10-x86_64-linux)" → ["nokogiri", "1.13.10"]; "rails (~> 7.0)" → ["rails", "~> 7.0"]. */
function entry(line: string): [string, string] {
  const m = /^(\S+?)!?(?:\s+\((.*)\))?$/.exec(line.trim());
  return [m?.[1] ?? line.trim(), m?.[2] ?? ""];
}

export function readGemfileLock(text: string, declared: Declared[]): LockResult {
  const nodes = new Map<string, GraphNode>();
  const directs: Declared[] = [];
  let section = "";
  let inSpecs = false;
  let current: GraphNode | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent === 0) {
      section = raw.trim();
      inSpecs = false;
      current = null;
      continue;
    }
    if (section === "DEPENDENCIES" && indent === 2) {
      const [name, range] = entry(raw);
      directs.push({ name, range, dev: false });
      continue;
    }
    if (section !== "GEM") continue;
    if (indent === 2) {
      inSpecs = raw.trim() === "specs:";
      continue;
    }
    if (!inSpecs) continue;
    if (indent === 4) {
      const [name, ver] = entry(raw);
      // El sufijo de plataforma (-x86_64-linux, -java) no es parte de la versión.
      const version = ver.replace(
        /-(x86|x64|arm|aarch|universal|java|mingw|mswin|darwin|linux|ruby)[\w.-]*$/,
        "",
      );
      if (!nodes.has(name)) {
        current = { name, version, deps: {} };
        nodes.set(name, current);
      } else current = null; // misma gema para otra plataforma
    } else if (indent === 6 && current) {
      const [dep, range] = entry(raw);
      current.deps[dep] = range;
    }
  }
  // Grupos de desarrollo: los da el Gemfile (el lock no los guarda).
  const devByName = new Map(declared.map((d) => [d.name, d.dev]));
  const roots = directs.map((d) => ({ name: d.name, range: d.range, dev: devByName.get(d.name) ?? false }));
  const { packages } = walkGraph(roots, nodes, (n) => (nodes.has(n) ? n : undefined));
  return { packages, warnings: missingWarning(declared, (n) => nodes.has(n)) };
}
