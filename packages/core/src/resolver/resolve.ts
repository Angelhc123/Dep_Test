import type { Dependency, ProjectFiles } from "../domain/types.js";
import { ecosystemPlugin, ecosystemPlugins } from "../ecosystems/index.js";
import type { DependencyBase, PendingResolution, ResolveContext } from "../ecosystems/types.js";
import { isSbomFile, readSbom } from "../parsers/sbom.js";
import { mapLimit } from "../sources/http.js";
import type { DependencyGraphSource, RegistrySource } from "../sources/ports.js";
import { compareVersions, exactVersion, maxSatisfying } from "../versions/index.js";

export interface ResolveOptions {
  /** Si no hay lockfile, estimar la versión con el registro del ecosistema. */
  estimate?: boolean;
  registry?: RegistrySource;
  /** Incluir devDependencies. Por defecto true. */
  includeDev?: boolean;
  /** Transitivas de las directas sin lockfile (Maven, Gradle, sbt…) desde un grafo resuelto (deps.dev). */
  graph?: DependencyGraphSource;
}

export interface ResolveResult {
  dependencies: Dependency[];
  /** Manifiestos efectivamente usados. */
  manifests: string[];
  warnings: string[];
}

function unresolved(
  base: DependencyBase,
  range: string,
  reason: string | null,
  pending: PendingResolution[],
): Dependency {
  const exact = reason ? null : exactVersion(base.ecosystem, range);
  if (exact) return { ...base, resolved: exact, resolution: "exact-pin" };
  const dep: Dependency = {
    ...base,
    resolved: null,
    resolution: "unknown",
    note: reason ?? `versión no determinable: rango "${range || "*"}" sin lockfile`,
  };
  if (!reason) pending.push({ dep, range });
  return dep;
}

async function estimate(pending: PendingResolution[], registry: RegistrySource, warnings: string[]) {
  await mapLimit(pending, 8, async ({ dep, range }) => {
    try {
      const versions = await registry.listVersions(dep.ecosystem, dep.name);
      if (!versions) {
        dep.note = `el paquete no existe en el registro de ${dep.ecosystem}`;
        return;
      }
      const best = maxSatisfying(
        dep.ecosystem,
        versions,
        range || ecosystemPlugin(dep.ecosystem).versions.anyRange,
      );
      if (best) {
        dep.resolved = best;
        dep.resolution = "registry-estimate";
        dep.note = `estimación: versión más alta publicada que cumple "${range || "*"}"`;
      }
    } catch (e) {
      warnings.push(`no se pudo estimar la versión de ${dep.name}: ${(e as Error).message}`);
    }
  });
}

/**
 * Completa las transitivas de las directas sin lockfile con el grafo resuelto de cada una.
 * Si dos directas traen el mismo paquete gana la versión más alta (como Gradle) y producción
 * gana a desarrollo. Las que ya vienen de un lockfile o son directas no se tocan.
 */
async function expandWithGraph(roots: Dependency[], graph: DependencyGraphSource, out: ResolveResult) {
  const known = new Set(out.dependencies.map((d) => `${d.ecosystem}:${d.sourceFile}:${d.name}`));
  const added = new Map<string, Dependency>();
  let failed = 0;
  await mapLimit(
    roots.filter((r) => r.resolved),
    6,
    async (root) => {
      let g;
      try {
        g = await graph.dependencies(root.ecosystem, root.name, root.resolved!);
      } catch {
        failed++;
        return;
      }
      if (!g) return;
      // BFS desde el nodo 0 (la directa) para la cadena más corta y quién pide cada una.
      const parent = new Map<number, { from: number; requirement: string }>();
      const queue = [0];
      const seen = new Set([0]);
      for (let i = 0; i < queue.length; i++) {
        for (const e of g.edges.filter((x) => x.from === queue[i])) {
          if (seen.has(e.to)) continue;
          seen.add(e.to);
          parent.set(e.to, { from: e.from, requirement: e.requirement });
          queue.push(e.to);
        }
      }
      for (const idx of queue.slice(1)) {
        const node = g.nodes[idx]!;
        const chain: string[] = [];
        for (let at: number | undefined = idx; at !== undefined && at !== 0; at = parent.get(at)?.from)
          chain.unshift(g.nodes[at]!.name);
        const p = parent.get(idx)!;
        const key = `${root.ecosystem}:${root.sourceFile}:${node.name}`;
        if (known.has(key)) continue;
        const dep: Dependency = {
          name: node.name,
          ecosystem: root.ecosystem,
          declared: "",
          resolved: node.version,
          resolution: "deps-dev",
          direct: false,
          dev: root.dev,
          path: [root.name, ...chain],
          sourceFile: root.sourceFile,
          requiredBy: { name: g.nodes[p.from]!.name, range: p.requirement },
          note: "transitiva según el grafo resuelto de deps.dev (sin lockfile)",
        };
        const prev = added.get(key);
        const better =
          !prev ||
          (prev.dev && !dep.dev) ||
          (prev.dev === dep.dev && compareVersions(dep.ecosystem, dep.resolved!, prev.resolved!) > 0);
        if (better) added.set(key, dep);
      }
    },
  );
  out.dependencies.push(...[...added.values()].sort((a, b) => a.name.localeCompare(b.name)));
  if (added.size)
    out.warnings.push(
      `${added.size} transitiva(s) obtenidas de deps.dev porque no hay lockfile: pueden diferir de lo que resuelva tu herramienta de build`,
    );
  if (failed)
    out.warnings.push(`deps.dev no respondió para ${failed} dependencia(s): sus transitivas no se analizan`);
}

/** Detecta los manifiestos de un proyecto y obtiene la lista de dependencias con su versión. */
export async function resolveProject(files: ProjectFiles, opts: ResolveOptions = {}): Promise<ResolveResult> {
  const out: ResolveResult = { dependencies: [], manifests: [], warnings: [] };
  const pending: PendingResolution[] = [];
  const ctx: ResolveContext = {
    files,
    paths: [...files.keys()].sort((a, b) => a.localeCompare(b)),
    includeDev: opts.includeDev ?? true,
    out,
    pending,
    expand: [],
    unresolved: (base, range, reason) => unresolved(base, range, reason, pending),
  };

  // Cada plugin lee sus propios manifiestos; el orden de los plugins es fijo (determinista).
  for (const plugin of ecosystemPlugins()) plugin.resolve(ctx);
  importSboms(ctx);

  if (pending.length && opts.estimate && opts.registry) await estimate(pending, opts.registry, out.warnings);
  if (ctx.expand.length && opts.graph) await expandWithGraph(ctx.expand, opts.graph, out);
  // Un mismo archivo puede alimentar varios ecosistemas (renv.lock: CRAN y Bioconductor).
  out.manifests = [...new Set(out.manifests)];

  if (!out.manifests.length) {
    out.warnings.push(
      "no se encontraron manifiestos compatibles (lockfiles o manifiestos de npm, PyPI, Maven/Gradle, NuGet, Go, Cargo, Composer, Bundler, Pub, Hex, CRAN, Julia, Swift, CocoaPods, Hackage, Conan, workflows de GitHub Actions o un SBOM CycloneDX/SPDX)",
    );
  }
  return out;
}

/**
 * SBOM importados (CycloneDX o SPDX en JSON): sus componentes se suman a lo que leyeron los
 * plugins, sin repetir los que ya salieron de un manifiesto o lockfile del mismo proyecto.
 */
function importSboms(ctx: ResolveContext): void {
  const known = new Set(ctx.out.dependencies.map((d) => `${d.ecosystem}|${d.name}|${d.resolved}`));
  for (const path of ctx.paths.filter(isSbomFile)) {
    let result;
    try {
      result = readSbom(ctx.files.get(path) ?? "", path);
    } catch (e) {
      ctx.out.warnings.push(`${path}: SBOM inválido (${(e as Error).message})`);
      continue;
    }
    ctx.out.warnings.push(...result.warnings);
    let added = 0;
    for (const d of result.dependencies) {
      if (d.dev && !ctx.includeDev) continue;
      const key = `${d.ecosystem}|${d.name}|${d.resolved}`;
      if (known.has(key)) continue;
      known.add(key);
      ctx.out.dependencies.push(d);
      added++;
    }
    // Solo cuenta como manifiesto si aportó algo que no estaba en los lockfiles del proyecto.
    if (added) ctx.out.manifests.push(path);
  }
}
