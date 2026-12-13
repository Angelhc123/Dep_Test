/** Mismo criterio que el motor (packages/core/src/project/files.ts), para filtrar antes de leer archivos. */
const IGNORED = new Set([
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
  "__pycache__", // Copias de dependencias de otros gestores (contienen manifiestos de terceros).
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
// Misma lista que packages/core (ecosystems/*.ts); la web no puede importar valores del core.
const MANIFESTS = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "pyproject.toml",
  "pipfile",
  "pipfile.lock",
  "poetry.lock",
  "uv.lock",
  "pdm.lock",
  "pubspec.yaml",
  "pubspec.lock",
  "go.mod",
  "cargo.toml",
  "cargo.lock",
  "composer.json",
  "composer.lock",
  "gemfile",
  "gemfile.lock",
  "gems.rb",
  "gems.locked",
  "mix.exs",
  "mix.lock",
  "description",
  "renv.lock",
  "project.toml",
  "manifest.toml",
  "juliaproject.toml",
  "juliamanifest.toml",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "gradle.lockfile",
  "gradle.properties",
  "libs.versions.toml",
  "build.sbt",
  "deps.edn",
  "project.clj",
  "packages.lock.json",
  "packages.config",
  "directory.packages.props",
  "package.swift",
  "package.resolved",
  "podfile.lock",
  "cabal.project.freeze",
  "cabal.freeze",
  "stack.yaml.lock",
  "conanfile.txt",
  "conanfile.py",
  "conan.lock",
]);
export const LOCKFILE_RE = /(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock)$/; // solo npm (aviso de NewScan)

/** Archivos que solo declaran la versión del runtime (fin de soporte); copia de core/analysis/lifecycle.ts. */
const RUNTIME_FILES = new Set([
  ".nvmrc",
  ".node-version",
  ".python-version",
  "runtime.txt",
  ".ruby-version",
  "global.json",
  ".tool-versions",
]);

const CONTAINER_FILE =
  /^(Dockerfile|Containerfile)(\..+)?$|\.(Dockerfile|Containerfile)$|^(docker-)?compose(\.[\w-]+)?\.ya?ml$/i;

export function isRuntimeFile(path: string): boolean {
  if (path.split("/").some((seg) => IGNORED.has(seg))) return false;
  const base = path.slice(path.lastIndexOf("/") + 1);
  // Los archivos VEX (.depscan-vex.json, *.openvex.json) también se envían: suprimen fallas declaradas.
  return (
    RUNTIME_FILES.has(base) ||
    CONTAINER_FILE.test(base) ||
    base.toLowerCase() === ".depscan-vex.json" ||
    /\.(openvex|vex)\.json$/i.test(base)
  );
}

export function isManifestPath(path: string): boolean {
  const parts = path.split("/");
  if (parts.some((p) => IGNORED.has(p))) return false;
  const name = parts.at(-1)!.toLowerCase();
  if (MANIFESTS.has(name) || /\.(cs|fs|vb)proj$|\.cabal$/.test(name)) return true;
  // SBOM importables (CycloneDX o SPDX en JSON).
  if (name === "bom.json" || name === "sbom.json" || /\.(cdx|cyclonedx|spdx|sbom)\.json$/.test(name))
    return true;
  // GitHub Actions: workflows y acciones compuestas.
  if (/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(path) || /^action\.ya?ml$/.test(name)) return true;
  return (
    name.endsWith(".txt") && (name.includes("requirements") || parts.slice(0, -1).includes("requirements"))
  );
}

export interface PickedFile {
  path: string;
  content: string;
  size: number;
}

/** Ruta relativa: al elegir una carpeta se quita la carpeta raíz ("mi-app/package.json" → "package.json"). */
function relativePath(file: File): string {
  const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  if (!rel) return file.name;
  const parts = rel.split("/");
  return parts.length > 1 ? parts.slice(1).join("/") : rel;
}

export async function readManifests(
  list: FileList | File[],
): Promise<{ files: PickedFile[]; skipped: number }> {
  const files: PickedFile[] = [];
  let skipped = 0;
  for (const f of Array.from(list)) {
    const path = relativePath(f);
    if (!(isManifestPath(path) || isRuntimeFile(path)) || f.size > 15 * 1024 * 1024) {
      skipped++;
      continue;
    }
    files.push({ path, content: await f.text(), size: f.size });
  }
  return { files, skipped };
}
