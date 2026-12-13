import { httpJson } from "../sources/http.js";
import { parseLockfile } from "../parsers/npm/lockfile.js";
import {
  parseBunLock,
  parsePnpmLock,
  parseYarnLock,
  type OtherLockInfo,
} from "../parsers/npm/other-locks.js";
import { nonRegistrySpec, parsePackageJson } from "../parsers/npm/package-json.js";
import {
  compareSemver,
  exactSemver,
  maxSatisfyingSemver,
  parseSemver,
  satisfiesSemver,
} from "../versions/semver.js";
import type { EcosystemPlugin, RemediationPlan, ResolveContext } from "./types.js";

/** Lockfiles por orden de preferencia si conviven en la misma carpeta. */
const LOCKFILES = [
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
] as const;

export const NPM_FILES = new Set<string>(["package.json", ...LOCKFILES]);

/** Gestor de paquetes según el lockfile (para los comandos de solución). */
type Manager = "npm" | "yarn" | "pnpm" | "bun";
function managerOf(sourceFile: string): Manager {
  const f = sourceFile.slice(sourceFile.lastIndexOf("/") + 1);
  return f === "yarn.lock" ? "yarn" : f === "pnpm-lock.yaml" ? "pnpm" : f === "bun.lock" ? "bun" : "npm";
}

const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

const inDir = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

function resolveDir(ctx: ResolveContext, dir: string) {
  const { files, out, includeDev } = ctx;
  const pkgPath = inDir(dir, "package.json");
  const lockName = LOCKFILES.find((l) => files.has(inDir(dir, l)));
  const lockPath = lockName ? inDir(dir, lockName) : undefined;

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

  if (lockPath && lockName !== "package-lock.json" && lockName !== "npm-shrinkwrap.json") {
    try {
      const text = files.get(lockPath)!;
      const roots = [...declared.entries()].map(([name, d]) => ({ name, range: d.range, dev: d.dev }));
      const lock: OtherLockInfo =
        lockName === "pnpm-lock.yaml"
          ? parsePnpmLock(text)
          : lockName === "yarn.lock"
            ? parseYarnLock(text, roots)
            : parseBunLock(text, roots);
      out.manifests.push(lockPath);
      out.warnings.push(...lock.warnings.map((w) => `${lockPath}: ${w}`));
      for (const p of lock.packages) {
        if (!includeDev && p.dev) continue;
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
      return;
    } catch (e) {
      out.warnings.push(`${lockPath}: ${(e as Error).message}; se usa solo package.json`);
    }
  }

  if (lockPath && (lockName === "package-lock.json" || lockName === "npm-shrinkwrap.json")) {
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
  if (files.has(inDir(dir, "bun.lockb")))
    out.warnings.push(
      `${inDir(dir, "bun.lockb")}: el formato binario de Bun no se puede leer; genera bun.lock con "bun install --save-text-lockfile"`,
    );
  out.warnings.push(`${pkgPath}: sin lockfile, las versiones exactas no se pueden garantizar`);
  for (const [name, d] of declared) {
    if (!includeDev && d.dev) continue;
    out.dependencies.push(ctx.unresolved(declaredBase(name, d), d.range, nonRegistrySpec(d.range)));
  }
}

function resolve(ctx: ResolveContext) {
  const npmDirs = new Set(ctx.paths.filter((p) => NPM_FILES.has(basename(p))).map(dirOf));
  const lockDirs = new Set(
    ctx.paths.filter((p) => (LOCKFILES as readonly string[]).includes(basename(p))).map(dirOf),
  );
  for (const dir of [...npmDirs].sort((a, b) => a.localeCompare(b))) {
    // Un package.json sin lockfile dentro de un proyecto con lockfile (workspace) ya está cubierto.
    const coveredByAncestor =
      !lockDirs.has(dir) && [...lockDirs].some((l) => (l === "" ? dir !== "" : dir.startsWith(`${l}/`)));
    if (coveredByAncestor) continue;
    resolveDir(ctx, dir);
  }
}

const COMMANDS: Record<
  Manager,
  {
    add: (pkg: string, dev: boolean) => string;
    update: (name: string) => string;
    install: string;
    why: (name: string) => string;
    overrides: (name: string, version: string) => unknown;
    overridesField: string;
  }
> = {
  npm: {
    add: (p, dev) => `npm install ${dev ? "-D " : ""}${p}`,
    update: (n) => `npm update ${n}`,
    install: "npm install",
    why: (n) => `npm ls ${n}`,
    overrides: (n, v) => ({ overrides: { [n]: v } }),
    overridesField: "overrides",
  },
  yarn: {
    add: (p, dev) => `yarn add ${dev ? "-D " : ""}${p}`,
    // "yarn up -R" en Yarn 2+; en Yarn 1 el equivalente es "yarn upgrade".
    update: (n) => `yarn up -R ${n}`,
    install: "yarn install",
    why: (n) => `yarn why ${n}`,
    overrides: (n, v) => ({ resolutions: { [n]: v } }),
    overridesField: "resolutions",
  },
  pnpm: {
    add: (p, dev) => `pnpm add ${dev ? "-D " : ""}${p}`,
    update: (n) => `pnpm update -r ${n}`,
    install: "pnpm install",
    why: (n) => `pnpm why ${n}`,
    overrides: (n, v) => ({ pnpm: { overrides: { [n]: v } } }),
    overridesField: "pnpm.overrides",
  },
  bun: {
    add: (p, dev) => `bun add ${dev ? "-d " : ""}${p}`,
    update: (n) => `bun update ${n}`,
    install: "bun install",
    why: (n) => `bun pm ls --all | grep ${n}`,
    overrides: (n, v) => ({ overrides: { [n]: v } }),
    overridesField: "overrides",
  },
};

function remediation({
  dep,
  recommended,
  newer,
}: Parameters<EcosystemPlugin["remediation"]>[0]): RemediationPlan {
  const m = managerOf(dep.sourceFile);
  const cmd = COMMANDS[m];
  const plan: RemediationPlan = { commands: [] };
  const { commands } = plan;
  if (dep.direct) {
    commands.push({
      label: "Actualizar la dependencia directa",
      command: cmd.add(`${dep.name}@${recommended}`, dep.dev),
    });
  } else {
    const parent = dep.requiredBy;
    plan.fixableByLockfileUpdate = parent ? newer.some((v) => satisfiesSemver(v, parent.range)) : undefined;
    if (plan.fixableByLockfileUpdate && parent) {
      commands.push({
        label: `${parent.name} acepta "${parent.range}": basta con actualizar el lockfile`,
        command: cmd.update(dep.name),
      });
    } else {
      const root = dep.path[0];
      if (root) {
        commands.push({
          label: `O actualiza la dependencia directa que la trae (${root}) a una versión que use ${dep.name} ≥ ${recommended}`,
          command: cmd.add(`${root}@latest`, false),
        });
      }
      plan.snippet = {
        file: "package.json",
        language: "json",
        content: JSON.stringify(cmd.overrides(dep.name, recommended), null, 2),
        note: `Fuerza la versión de la transitiva con ${cmd.overridesField}. ${parent ? `${parent.name} pide "${parent.range}"; ` : ""}verifica que siga funcionando y luego ejecuta ${cmd.install}.`,
      };
      commands.unshift({
        label: `Forzar la versión con ${cmd.overridesField} (ver fragmento) y reinstalar`,
        command: cmd.install,
      });
    }
  }
  commands.push({ label: "Verificar", command: cmd.why(dep.name) });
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
