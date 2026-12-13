import { httpJson } from "../sources/http.js";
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

function resolve(ctx: ResolveContext) {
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
  isManifest: isRequirementsFile,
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
