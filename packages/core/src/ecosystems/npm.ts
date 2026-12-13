import { httpJson } from "../sources/http.js";
import { parseLockfile } from "../parsers/npm/lockfile.js";
import { nonRegistrySpec, parsePackageJson } from "../parsers/npm/package-json.js";
import {
  compareSemver,
  exactSemver,
  maxSatisfyingSemver,
  parseSemver,
  satisfiesSemver,
} from "../versions/semver.js";
import type { EcosystemPlugin, RemediationPlan, ResolveContext } from "./types.js";

export const NPM_FILES = new Set(["package.json", "package-lock.json", "npm-shrinkwrap.json"]);

const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

const inDir = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

function resolveDir(ctx: ResolveContext, dir: string) {
  const { files, out, includeDev } = ctx;
  const pkgPath = inDir(dir, "package.json");
  const lockPath = files.has(inDir(dir, "npm-shrinkwrap.json"))
    ? inDir(dir, "npm-shrinkwrap.json")
    : files.has(inDir(dir, "package-lock.json"))
      ? inDir(dir, "package-lock.json")
      : undefined;

  let declared = new Map<string, { range: string; dev: boolean }>();
  const pkgText = files.get(pkgPath);
  if (pkgText !== undefined) {
    try {
      const info = parsePackageJson(pkgText);
      declared = new Map(info.dependencies.map((d) => [d.name, { range: d.range, dev: d.dev }]));
      out.manifests.push(pkgPath);
    } catch (e) {
      out.warnings.push(`${pkgPath}: ${(e as Error).message}`);
    }
  }

  const declaredBase = (name: string, d: { range: string; dev: boolean }) => ({
    name,
    ecosystem: "npm" as const,
    declared: d.range,
    direct: true,
    dev: d.dev,
    path: [name],
    sourceFile: pkgPath,
  });

  if (lockPath) {
    const lockText = files.get(lockPath)!;
    try {
      const lock = parseLockfile(lockText);
      out.manifests.push(lockPath);
      out.warnings.push(...lock.warnings.map((w) => `${lockPath}: ${w}`));
      const seen = new Set<string>();
      for (const p of lock.packages) {
        if (!includeDev && p.dev) continue;
        seen.add(p.name);
        out.dependencies.push({
          name: p.name,
          ecosystem: "npm",
          declared: p.direct ? (declared.get(p.name)?.range ?? "") : "",
          resolved: p.version,
          resolution: "lockfile",
          direct: p.direct,
          dev: p.dev,
          path: p.path,
          sourceFile: lockPath,
          ...(p.requiredBy ? { requiredBy: p.requiredBy } : {}),
        });
      }
      const missing = [...declared.entries()].filter(([n, d]) => !seen.has(n) && (includeDev || !d.dev));
      if (missing.length) {
        out.warnings.push(
          `${lockPath}: ${missing.length} dependencia(s) de package.json no están en el lockfile (¿lockfile desactualizado?)`,
        );
        for (const [name, d] of missing) {
          out.dependencies.push(ctx.unresolved(declaredBase(name, d), d.range, nonRegistrySpec(d.range)));
        }
      }
      return;
    } catch (e) {
      out.warnings.push(`${lockPath}: ${(e as Error).message}; se usa solo package.json`);
    }
  }

  if (!declared.size) return;
  out.warnings.push(`${pkgPath}: sin package-lock.json, las versiones exactas no se pueden garantizar`);
  for (const [name, d] of declared) {
    if (!includeDev && d.dev) continue;
    out.dependencies.push(ctx.unresolved(declaredBase(name, d), d.range, nonRegistrySpec(d.range)));
  }
}

function resolve(ctx: ResolveContext) {
  const npmDirs = new Set(ctx.paths.filter((p) => NPM_FILES.has(basename(p))).map(dirOf));
  const lockDirs = new Set(
    ctx.paths.filter((p) => /(^|\/)(package-lock\.json|npm-shrinkwrap\.json)$/.test(p)).map(dirOf),
  );
  for (const dir of [...npmDirs].sort((a, b) => a.localeCompare(b))) {
    // Un package.json sin lockfile dentro de un proyecto con lockfile (workspace) ya está cubierto.
    const coveredByAncestor =
      !lockDirs.has(dir) && [...lockDirs].some((l) => (l === "" ? dir !== "" : dir.startsWith(`${l}/`)));
    if (coveredByAncestor) continue;
    resolveDir(ctx, dir);
  }
}

function remediation({
  dep,
  recommended,
  newer,
}: Parameters<EcosystemPlugin["remediation"]>[0]): RemediationPlan {
  const plan: RemediationPlan = { commands: [] };
  const { commands } = plan;
  if (dep.direct) {
    commands.push({
      label: "Actualizar la dependencia directa",
      command: `npm install ${dep.dev ? "-D " : ""}${dep.name}@${recommended}`,
    });
  } else {
    const parent = dep.requiredBy;
    plan.fixableByLockfileUpdate = parent ? newer.some((v) => satisfiesSemver(v, parent.range)) : undefined;
    if (plan.fixableByLockfileUpdate && parent) {
      commands.push({
        label: `${parent.name} acepta "${parent.range}": basta con actualizar el lockfile`,
        command: `npm update ${dep.name}`,
      });
    } else {
      const root = dep.path[0];
      if (root) {
        commands.push({
          label: `O actualiza la dependencia directa que la trae (${root}) a una versión que use ${dep.name} ≥ ${recommended}`,
          command: `npm install ${root}@latest`,
        });
      }
      plan.snippet = {
        file: "package.json",
        language: "json",
        content: JSON.stringify({ overrides: { [dep.name]: recommended } }, null, 2),
        note: `Fuerza la versión de la transitiva. ${parent ? `${parent.name} pide "${parent.range}"; ` : ""}verifica que siga funcionando y luego ejecuta npm install.`,
      };
      commands.unshift({
        label: "Forzar la versión con overrides (ver fragmento) y reinstalar",
        command: "npm install",
      });
    }
  }
  commands.push({ label: "Verificar", command: "npm ls " + dep.name });
  return plan;
}

interface NpmPackument {
  versions?: Record<string, { deprecated?: string }>;
}

export const npmPlugin: EcosystemPlugin = {
  id: "npm",
  label: "npm",
  osvName: "npm",
  purlType: "npm",
  shortTag: "",
  versions: {
    isValid: (v) => parseSemver(v) !== null,
    compare: compareSemver,
    satisfies: satisfiesSemver,
    maxSatisfying: maxSatisfyingSemver,
    exact: exactSemver,
    major: (v) => parseSemver(v)?.major ?? null,
    isStable: (v) => (parseSemver(v)?.prerelease.length ?? 1) === 0,
    anyRange: "*",
  },
  normalizeName: (n) => n,
  isManifest: (path) => NPM_FILES.has(basename(path)),
  resolve,
  registry: {
    async packageInfo(name, { fetchImpl }) {
      const url = `https://registry.npmjs.org/${name.replace("/", "%2f")}`;
      const res = await httpJson<NpmPackument>(url, {
        // Formato abreviado: mucho más liviano que el documento completo.
        headers: { Accept: "application/vnd.npm.install-v1+json" },
        fetchImpl,
      });
      if (!res?.versions) return null;
      const deprecated: Record<string, string> = {};
      for (const [v, meta] of Object.entries(res.versions)) {
        if (typeof meta.deprecated === "string" && meta.deprecated) deprecated[v] = meta.deprecated;
      }
      // npm no tiene "yanked": una versión retirada (unpublish) desaparece del registro.
      return { versions: Object.keys(res.versions), deprecated, yanked: {} };
    },
  },
  remediation,
  patchNote:
    "Si no puedes actualizar, puedes portar el commit de corrección con patch-package (npx patch-package <paquete>) como medida temporal.",
  installCommand: "npm install",
};
