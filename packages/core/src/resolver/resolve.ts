import type { Dependency, ProjectFiles } from "../domain/types.js";
import { ecosystemPlugin, ecosystemPlugins } from "../ecosystems/index.js";
import type { DependencyBase, PendingResolution, ResolveContext } from "../ecosystems/types.js";
import { mapLimit } from "../sources/http.js";
import type { RegistrySource } from "../sources/ports.js";
import { exactVersion, maxSatisfying } from "../versions/index.js";

export interface ResolveOptions {
  /** Si no hay lockfile, estimar la versión con el registro del ecosistema. */
  estimate?: boolean;
  registry?: RegistrySource;
  /** Incluir devDependencies. Por defecto true. */
  includeDev?: boolean;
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
    unresolved: (base, range, reason) => unresolved(base, range, reason, pending),
  };

  // Cada plugin lee sus propios manifiestos; el orden de los plugins es fijo (determinista).
  for (const plugin of ecosystemPlugins()) plugin.resolve(ctx);

  if (pending.length && opts.estimate && opts.registry) await estimate(pending, opts.registry, out.warnings);

  if (!out.manifests.length) {
    out.warnings.push(
      "no se encontraron manifiestos compatibles (package.json y lockfiles de npm/yarn/pnpm/bun, requirements.txt, pyproject.toml, Pipfile, pubspec.yaml, go.mod, Cargo.toml, composer.json, Gemfile, mix.exs, DESCRIPTION/renv.lock o Project.toml)",
    );
  }
  return out;
}
