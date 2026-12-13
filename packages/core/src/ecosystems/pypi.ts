import { httpJson } from "../sources/http.js";
import {
  parsePdmLock,
  parsePipfile,
  parsePipfileLock,
  parsePoetryLock,
  parsePyproject,
  parseUvLock,
  type PyDeclared,
  type PyLockInfo,
} from "../parsers/pypi/project.js";
import { normalizePyName, parseRequirements } from "../parsers/pypi/requirements.js";
import {
  comparePep440,
  exactPep440,
  isPrerelease,
  maxSatisfyingPep440,
  parsePep440,
  satisfiesPep440,
} from "../versions/pep440.js";
import type { EcosystemPlugin, ResolveContext } from "./types.js";

const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** requirements.txt, requirements-dev.txt, requirements/base.txt, dev-requirements.txt… */
export function isRequirementsFile(path: string): boolean {
  const name = basename(path).toLowerCase();
  if (!name.endsWith(".txt")) return false;
  return name.includes("requirements") || path.toLowerCase().split("/").slice(0, -1).includes("requirements");
}

/** Manifiestos y lockfiles de proyecto (además de requirements*.txt). Lockfiles por preferencia. */
const PY_LOCKS = ["poetry.lock", "uv.lock", "pdm.lock", "Pipfile.lock"] as const;
const PY_PROJECT_FILES = new Set<string>(["pyproject.toml", "Pipfile", ...PY_LOCKS]);

export const isPythonManifest = (path: string) =>
  isRequirementsFile(path) || PY_PROJECT_FILES.has(basename(path));

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const inDir = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** pyproject.toml / Pipfile con su lockfile (si lo hay), carpeta por carpeta. */
function resolveProjects(ctx: ResolveContext) {
  const { files, out, includeDev } = ctx;
  const dirs = new Set(ctx.paths.filter((p) => PY_PROJECT_FILES.has(basename(p))).map(dirOf));
  for (const dir of [...dirs].sort((a, b) => a.localeCompare(b))) {
    // Dependencias declaradas: pyproject.toml y, si no, Pipfile.
    let declared: PyDeclared[] = [];
    let manifest: string | undefined;
    for (const name of ["pyproject.toml", "Pipfile"]) {
      const path = inDir(dir, name);
      const text = files.get(path);
      if (text === undefined) continue;
      try {
        if (name === "pyproject.toml") {
          const r = parsePyproject(text, path);
          out.warnings.push(...r.warnings);
          declared = r.deps;
        } else declared = parsePipfile(text);
        manifest = path;
        out.manifests.push(path);
        break;
      } catch (e) {
        out.warnings.push(`${path}: ${(e as Error).message}`);
      }
    }
    const roots = declared.map((d) => ({ name: d.name, range: d.specifier, dev: d.dev }));
    const lockName = PY_LOCKS.find((l) => files.has(inDir(dir, l)));
    if (lockName) {
      const lockPath = inDir(dir, lockName);
      try {
        const text = files.get(lockPath)!;
        const lock: PyLockInfo =
          lockName === "poetry.lock"
            ? parsePoetryLock(text, roots)
            : lockName === "uv.lock"
              ? parseUvLock(text, roots)
              : lockName === "pdm.lock"
                ? parsePdmLock(text, roots)
                : parsePipfileLock(text, roots);
        out.manifests.push(lockPath);
        out.warnings.push(...lock.warnings.map((w) => `${lockPath}: ${w}`));
        const specOf = new Map(declared.map((d) => [d.name, d.specifier]));
        for (const p of lock.packages) {
          if (!includeDev && p.dev) continue;
          out.dependencies.push({
            name: p.name,
            ecosystem: "PyPI",
            declared: p.direct ? (specOf.get(p.name) ?? "") : "",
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
    out.warnings.push(`${manifest}: sin lockfile, las versiones exactas no se pueden garantizar`);
    for (const d of declared) {
      if (!includeDev && d.dev) continue;
      const base = {
        name: d.name,
        ecosystem: "PyPI" as const,
        declared: d.specifier,
        direct: true,
        dev: d.dev,
        path: [d.name],
        sourceFile: manifest,
      };
      out.dependencies.push(ctx.unresolved(base, d.specifier, d.nonRegistry ?? null));
    }
  }
}

function resolve(ctx: ResolveContext) {
  resolveProjects(ctx);
  const reqFiles = ctx.paths.filter(isRequirementsFile);
  if (!reqFiles.length) return;
  const { out } = ctx;
  const read = (p: string) => ctx.files.get(p);
  // Archivos incluidos por otro con -r no se analizan como entrada propia (evita duplicados).
  const parsed = reqFiles.map((f) => ({ file: f, info: parseRequirements(f, read) }));
  const included = new Set(parsed.flatMap((p) => p.info.files.slice(1)));
  for (const { file, info } of parsed) {
    if (included.has(file)) continue;
    out.manifests.push(...info.files.filter((f) => !out.manifests.includes(f)));
    out.warnings.push(...info.warnings);
    const seen = new Set<string>();
    for (const d of info.dependencies) {
      const key = `${d.name}|${d.specifier}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const base = {
        name: d.name,
        ecosystem: "PyPI" as const,
        declared: d.specifier,
        direct: true,
        dev: /dev|test/i.test(d.file),
        path: [d.name],
        sourceFile: d.file,
      };
      out.dependencies.push(ctx.unresolved(base, d.specifier, d.nonRegistry ?? null));
    }
  }
}

interface PyPiProject {
  releases?: Record<string, { yanked?: boolean; yanked_reason?: string | null }[]>;
}

export const pypiPlugin: EcosystemPlugin = {
  id: "PyPI",
  label: "PyPI",
  osvName: "PyPI",
  purlType: "pypi",
  shortTag: " (py)",
  versions: {
    isValid: (v) => parsePep440(v) !== null,
    compare: comparePep440,
    satisfies: satisfiesPep440,
    maxSatisfying: maxSatisfyingPep440,
    exact: exactPep440,
    major: (v) => {
      const p = parsePep440(v);
      return p ? (p.release[0] ?? 0) : null;
    },
    isStable: (v) => {
      const p = parsePep440(v);
      return p !== null && !isPrerelease(p);
    },
    anyRange: ">=0",
  },
  normalizeName: normalizePyName,
  isManifest: isPythonManifest,
  resolve,
  registry: {
    async packageInfo(name, { fetchImpl }) {
      const res = await httpJson<PyPiProject>(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`, {
        fetchImpl,
      });
      if (!res?.releases) return null;
      const versions: string[] = [];
      const yanked: Record<string, string> = {};
      for (const [v, files] of Object.entries(res.releases)) {
        // Retirada si todos sus archivos lo están (PEP 592).
        if (files.length > 0 && files.every((f) => f.yanked)) yanked[v] = files[0]?.yanked_reason ?? "";
        else versions.push(v);
      }
      // PyPI no tiene "deprecated" por versión.
      return { versions, deprecated: {}, yanked };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [{ label: "Actualizar el paquete", command: `pip install "${dep.name}==${recommended}"` }],
    snippet: {
      file: dep.sourceFile,
      language: "text",
      content: `${dep.name}==${recommended}`,
      note: `Reemplaza la línea de ${dep.name} (actualmente "${dep.declared || dep.resolved}").`,
    },
  }),
  patchNote:
    "Si no puedes actualizar, puedes aplicar el commit de corrección en un fork o paquete propio como medida temporal.",
  installCommand: "pip install -r requirements.txt",
};
