import type { Ecosystem } from "../domain/types.js";
import type { GraphPackage } from "../parsers/graph.js";
import type { ResolveContext } from "./types.js";

/** Dependencia declarada en un manifiesto (antes de saber la versión exacta). */
export interface Declared {
  name: string;
  /** Rango en la sintaxis del ecosistema ("^1.2", "~> 2.0", ">= 1.0"); vacío si no hay. */
  range: string;
  dev: boolean;
  /** Motivo si no viene del registro (git, ruta local, URL). */
  nonRegistry?: string;
}

export interface LockResult {
  packages: GraphPackage[];
  warnings: string[];
}

export interface DirectorySpec {
  ecosystem: Ecosystem;
  /** Manifiestos por orden de preferencia (nombre de archivo). */
  manifests: string[];
  /** Lockfiles por orden de preferencia. */
  locks: string[];
  /** Manifiestos de nombre variable (p. ej. "*.cabal"), después de los de `manifests`. */
  matchManifest?: (fileName: string) => boolean;
  readManifest?(text: string, path: string): Declared[];
  readLock(text: string, declared: Declared[], path: string): LockResult;
  /** Mensaje si hay manifiesto pero no lockfile. */
  noLockWarning: string;
}

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const inDir = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** Aviso estándar si el lockfile no contiene alguna dependencia declarada. */
export function missingWarning(declared: Declared[], found: (name: string) => boolean): string[] {
  const missing = declared.filter((d) => !d.nonRegistry && !found(d.name));
  if (!missing.length) return [];
  return [
    `${missing.length} dependencia(s) declaradas no están en el lockfile (¿lockfile desactualizado?): ${missing
      .slice(0, 5)
      .map((d) => d.name)
      .join(", ")}`,
  ];
}

/**
 * Resolutor común: en cada carpeta con un manifiesto o lockfile del ecosistema, lee las
 * dependencias declaradas y, si hay lockfile, las versiones exactas con su grafo; si no,
 * deja las declaradas pendientes de estimación (o fijas si el rango es exacto).
 */
export function resolveByDirectory(
  ctx: ResolveContext,
  spec: DirectorySpec,
  normalize: (n: string) => string,
) {
  const { files, out, includeDev } = ctx;
  const wanted = new Set([...spec.manifests, ...spec.locks]);
  const matches = (p: string) => wanted.has(baseOf(p)) || (spec.matchManifest?.(baseOf(p)) ?? false);
  const dirs = [...new Set(ctx.paths.filter(matches).map(dirOf))].sort((a, b) => a.localeCompare(b));
  for (const dir of dirs) {
    let declared: Declared[] = [];
    let manifest: string | undefined;
    const patterned = spec.matchManifest
      ? ctx.paths.filter((p) => dirOf(p) === dir && spec.matchManifest!(baseOf(p))).map(baseOf)
      : [];
    for (const name of [...spec.manifests, ...patterned]) {
      const path = inDir(dir, name);
      const text = files.get(path);
      if (text === undefined || !spec.readManifest) continue;
      try {
        declared = spec.readManifest(text, path);
        manifest = path;
        out.manifests.push(path);
        break;
      } catch (e) {
        out.warnings.push(`${path}: ${(e as Error).message}`);
      }
    }
    const lockName = spec.locks.find((l) => files.has(inDir(dir, l)));
    if (lockName) {
      const lockPath = inDir(dir, lockName);
      try {
        const lock = spec.readLock(files.get(lockPath)!, declared, lockPath);
        out.manifests.push(lockPath);
        out.warnings.push(...lock.warnings.map((w) => `${lockPath}: ${w}`));
        const rangeOf = new Map(declared.map((d) => [normalize(d.name), d.range]));
        for (const p of lock.packages) {
          if (!includeDev && p.dev) continue;
          out.dependencies.push({
            name: p.name,
            ecosystem: spec.ecosystem,
            declared: p.direct ? (rangeOf.get(normalize(p.name)) ?? "") : "",
            resolved: p.version,
            resolution: "lockfile",
            direct: p.direct,
            dev: p.dev,
            path: p.path,
            sourceFile: lockPath,
            ...(p.requiredBy ? { requiredBy: p.requiredBy } : {}),
          });
        }
        continue;
      } catch (e) {
        out.warnings.push(`${lockPath}: ${(e as Error).message}; se usan solo las dependencias declaradas`);
      }
    }
    if (!manifest || !declared.length) continue;
    out.warnings.push(`${manifest}: ${spec.noLockWarning}`);
    for (const d of declared) {
      if (!includeDev && d.dev) continue;
      const base = {
        name: d.name,
        ecosystem: spec.ecosystem,
        declared: d.range,
        direct: true,
        dev: d.dev,
        path: [d.name],
        sourceFile: manifest,
      };
      out.dependencies.push(ctx.unresolved(base, d.range, d.nonRegistry ?? null));
    }
  }
}

/** Paquetes de un lockfile sin grafo: los declarados son directos, el resto transitivos. */
export function flatPackages(
  list: { name: string; version: string; dev?: boolean; direct?: boolean }[],
  declared: Declared[],
  normalize: (n: string) => string,
): GraphPackage[] {
  const decl = new Map(declared.map((d) => [normalize(d.name), d]));
  return list.map((p) => {
    const d = decl.get(normalize(p.name));
    const direct = p.direct ?? (d !== undefined || !declared.length);
    return { name: p.name, version: p.version, direct, dev: p.dev ?? d?.dev ?? false, path: [p.name] };
  });
}

/** Raíces cuando no hay manifiesto: paquetes que ningún otro pide. */
export function rootsFromGraph(
  nodes: Map<string, { name: string; deps: Record<string, string> }>,
): Declared[] {
  const required = new Set<string>();
  for (const n of nodes.values()) for (const d of Object.keys(n.deps)) required.add(d);
  return [...nodes.values()]
    .filter((n) => !required.has(n.name))
    .map((n) => ({ name: n.name, range: "", dev: false }));
}
