import type { Declared, LockResult } from "../../ecosystems/common.js";
import { walkGraph, type GraphNode } from "../graph.js";

/**
 * .NET (NuGet): packages.lock.json (grafo completo por framework), *.csproj/*.fsproj/*.vbproj
 * (PackageReference), Directory.Packages.props (versiones centrales) y packages.config.
 * Una versión sola en NuGet es un mínimo, pero NuGet instala la MÁS BAJA que lo cumple: por eso
 * se toma como exacta ("[1.2.3]").
 */
const attr = (tagText: string, name: string) =>
  new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(tagText)?.[1];

/** Versión de NuGet → rango del dialecto: "1.2.3" (mínimo) se toma como exacta. */
const asRange = (v: string) => (/^[\d.]+(-[\w.]+)?$/.test(v.trim()) ? `[${v.trim()}]` : v.trim());

export function readCentralVersions(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/<PackageVersion\b([^>]*)\/?>/gi)) {
    const id = attr(m[1]!, "Include");
    const v = attr(m[1]!, "Version");
    if (id && v) out.set(id.toLowerCase(), v);
  }
  return out;
}

export function readProjectFile(text: string, central: Map<string, string>): Declared[] {
  const xml = text.replace(/<!--[\s\S]*?-->/g, "");
  const out: Declared[] = [];
  for (const m of xml.matchAll(/<PackageReference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PackageReference>)/gi)) {
    const head = m[1]!;
    const body = m[2] ?? "";
    const id = attr(head, "Include") ?? attr(head, "Update");
    if (!id) continue;
    const v =
      attr(head, "VersionOverride") ??
      attr(head, "Version") ??
      /<Version>\s*([^<]+?)\s*<\/Version>/i.exec(body)?.[1] ??
      central.get(id.toLowerCase());
    const privateAll = /all/i.test(
      attr(head, "PrivateAssets") ?? /<PrivateAssets>([^<]*)</i.exec(body)?.[1] ?? "",
    );
    const version = v && !v.includes("$(") ? v : "";
    out.push({
      name: id,
      range: version ? asRange(version) : "",
      dev: privateAll, // analizadores y herramientas de compilación
      ...(version ? {} : { nonRegistry: "versión definida en una propiedad de MSBuild" }),
    });
  }
  return out;
}

export function readPackagesConfig(text: string): Declared[] {
  return [...text.matchAll(/<package\b([^>]*)\/?>/gi)].flatMap((m) => {
    const id = attr(m[1]!, "id");
    const v = attr(m[1]!, "version");
    return id && v
      ? [{ name: id, range: `[${v}]`, dev: attr(m[1]!, "developmentDependency") === "true" }]
      : [];
  });
}

interface LockEntry {
  type?: string;
  resolved?: string;
  dependencies?: Record<string, string>;
}

export function readNugetLock(text: string, declared: Declared[]): LockResult {
  const doc = JSON.parse(text) as { dependencies?: Record<string, Record<string, LockEntry>> };
  const nodes = new Map<string, GraphNode>();
  const directs = new Map<string, string>();
  for (const framework of Object.values(doc.dependencies ?? {})) {
    for (const [name, e] of Object.entries(framework)) {
      if (!e.resolved || e.type === "Project") continue;
      const key = name.toLowerCase();
      const deps: Record<string, string> = {};
      for (const [d, r] of Object.entries(e.dependencies ?? {})) deps[d.toLowerCase()] = r;
      const prev = nodes.get(key);
      if (prev) Object.assign(prev.deps, deps);
      else nodes.set(key, { name, version: e.resolved, deps });
      if (e.type === "Direct") directs.set(key, name);
    }
  }
  const devByName = new Map(declared.map((d) => [d.name.toLowerCase(), d.dev]));
  const roots = [...directs.keys()].map((k) => ({ name: k, range: "", dev: devByName.get(k) ?? false }));
  const { packages } = walkGraph(roots, nodes, (n) =>
    nodes.has(n.toLowerCase()) ? n.toLowerCase() : undefined,
  );
  // El camino usa las claves en minúsculas: se devuelve el nombre original.
  const original = new Map([...nodes.entries()].map(([k, n]) => [k, n.name]));
  for (const p of packages) p.path = p.path.map((s) => original.get(s) ?? s);
  return { packages, warnings: [] };
}
