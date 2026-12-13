import type { Dependency, Ecosystem, ProjectFiles, Remediation } from "../domain/types.js";
import type { PackageInfo } from "../sources/ports.js";

/** Reglas de versión de un ecosistema (semver, PEP 440, Maven…). */
export interface VersionScheme {
  isValid(v: string): boolean;
  compare(a: string, b: string): number;
  satisfies(version: string, range: string): boolean;
  maxSatisfying(versions: string[], range: string): string | null;
  /** Versión exacta si el rango fija una sola ("1.2.3", "==1.2.3"); si no, null. */
  exact(range: string): string | null;
  /** Primer componente de la versión (mayor). */
  major(v: string): number | null;
  /** Versión estable (no prerelease). */
  isStable(v: string): boolean;
  /** Rango que acepta cualquier versión ("*", ">=0"). */
  anyRange: string;
}

/** Dependencia aún sin versión exacta, que el resolutor puede estimar con el registro. */
export interface PendingResolution {
  dep: Dependency;
  range: string;
}

export type DependencyBase = Omit<Dependency, "resolved" | "resolution" | "note">;

export interface ResolveOutput {
  dependencies: Dependency[];
  manifests: string[];
  warnings: string[];
}

/** Lo que el resolutor entrega a cada plugin para leer sus manifiestos. */
export interface ResolveContext {
  files: ProjectFiles;
  /** Rutas del proyecto, ordenadas. */
  paths: string[];
  includeDev: boolean;
  out: ResolveOutput;
  pending: PendingResolution[];
  /**
   * Directas sin lockfile cuyas transitivas se piden a una fuente de grafos (deps.dev).
   * El plugin las agrega aquí además de a `out.dependencies`.
   */
  expand: Dependency[];
  /**
   * Crea una dependencia sin lockfile: si el rango fija una versión exacta la usa
   * ("exact-pin"); si no, la deja pendiente de estimación. `reason` (no null) indica que
   * no se puede resolver con el registro (git, URL, ruta local…).
   */
  unresolved(base: DependencyBase, range: string, reason: string | null): Dependency;
}

export interface RemediationContext {
  dep: Dependency;
  recommended: string;
  /** Versiones seguras más nuevas que la actual. */
  newer: string[];
}

export interface RemediationPlan {
  commands: Remediation["commands"];
  snippet?: Remediation["snippet"];
  fixableByLockfileUpdate?: boolean;
}

export interface RegistryAdapter {
  /** Versiones publicadas y su estado (deprecada, retirada). null si el paquete no existe. */
  packageInfo(name: string, http: { fetchImpl?: typeof fetch }): Promise<PackageInfo | null>;
}

/**
 * Todo lo que el motor necesita saber de un ecosistema. Añadir un ecosistema es
 * escribir un plugin y registrarlo en `ecosystems/index.ts`; el resto del motor no cambia.
 */
export interface EcosystemPlugin {
  id: Ecosystem;
  /** Nombre que se muestra al usuario. */
  label: string;
  /** Nombre del ecosistema en OSV (campo affected[].package.ecosystem). */
  osvName: string;
  /**
   * Fuente que descubre sus vulnerabilidades: OSV (por defecto) u OSS Index, solo para los
   * ecosistemas que OSV no cubre (regla 2 del plan: una sola fuente descubre en cada ecosistema).
   */
  discovery?: "osv" | "ossindex" | "osv-package";
  /** Tipo de Package URL (https://github.com/package-url/purl-spec), para SBOM. */
  purlType: string;
  /** Sufijo corto en reportes de texto (vacío para el ecosistema "por defecto"). */
  shortTag: string;
  versions: VersionScheme;
  /** Normaliza el nombre para compararlo con OSV (PyPI: minúsculas y "-"). */
  normalizeName(name: string): string;
  /** ¿La ruta es un manifiesto o lockfile de este ecosistema? */
  isManifest(path: string): boolean;
  /** Lee los manifiestos del proyecto y agrega las dependencias a `ctx.out`. */
  resolve(ctx: ResolveContext): void;
  registry?: RegistryAdapter;
  /** Comandos y fragmentos para aplicar la versión recomendada. */
  remediation(ctx: RemediationContext): RemediationPlan;
  /** Nota sobre cómo aplicar un commit de corrección si no se puede actualizar. */
  patchNote: string;
  /** Comando para reinstalar tras editar el manifiesto (extensión de VS Code). */
  installCommand: string;
}
