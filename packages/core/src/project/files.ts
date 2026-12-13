import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { ProjectFiles } from "../domain/types.js";
import { isRuntimeFile } from "../analysis/lifecycle.js";
import { isVexFile } from "../analysis/vex.js";
import { isSbomFile } from "../parsers/sbom.js";
import { ecosystemPlugins } from "../ecosystems/index.js";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  "venv",
  ".venv",
  "env",
  ".tox",
  "site-packages",
  "__pycache__",
  "bower_components", // Copias de dependencias de otros gestores (contienen manifiestos de terceros).
  "vendor", // Go, PHP, Ruby
  "target", // Rust
  "deps", // Elixir
  "_build", // Elixir
  ".dart_tool", // Flutter/Dart
  ".pub-cache",
  ".bundle", // Ruby
  "renv", // R (renv/library)
  ".cargo",
]);

export { NPM_FILES } from "../ecosystems/npm.js";
export { isRequirementsFile } from "../ecosystems/pypi.js";

/** Tamaño máximo por archivo (los lockfiles grandes rondan 1-5 MB). */
export const MAX_FILE_BYTES = 15 * 1024 * 1024;

export function isIgnoredPath(path: string): boolean {
  return path.split("/").some((seg) => IGNORED_DIRS.has(seg));
}

/** ¿Es un manifiesto o lockfile de algún ecosistema soportado? */
export function isManifestPath(path: string): boolean {
  if (isIgnoredPath(path)) return false;
  return isSbomFile(path) || ecosystemPlugins().some((p) => p.isManifest(path));
}

/**
 * ¿Hay que leer este archivo? Manifiestos y lockfiles, más los que solo declaran la versión del
 * runtime (.nvmrc, .python-version, global.json…), usados para el fin de soporte (Fase 7).
 */
export function isProjectFile(path: string): boolean {
  if (isIgnoredPath(path)) return false;
  return isManifestPath(path) || isRuntimeFile(path) || isVexFile(path);
}

/** Lee del disco los manifiestos de un proyecto (recursivo, ignorando node_modules, venv, etc.). */
export async function readProjectDirectory(root: string, maxFiles = 300): Promise<ProjectFiles> {
  const files: ProjectFiles = new Map();
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.size >= maxFiles) return;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        // Carpetas ocultas no, salvo .github (workflows de GitHub Actions).
        if (!IGNORED_DIRS.has(e.name) && (!e.name.startsWith(".") || e.name === ".github")) await walk(full);
        continue;
      }
      if (!e.isFile()) continue;
      const rel = relative(root, full).split(sep).join("/");
      if (!isProjectFile(rel)) continue;
      if ((await stat(full)).size > MAX_FILE_BYTES) continue;
      files.set(rel, await readFile(full, "utf8"));
    }
  };
  await walk(root);
  return files;
}
