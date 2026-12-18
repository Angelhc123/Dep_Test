import type { Ecosystem, EpssScore, ExploitRef, KevEntry } from "../domain/types.js";

/** Puertos (interfaces) que el motor necesita del exterior. Los adaptadores los implementan. */

export interface PackageQuery {
  name: string;
  ecosystem: Ecosystem;
  version: string;
}

export interface OsvEvent {
  introduced?: string;
  fixed?: string;
  last_affected?: string;
  limit?: string;
}

export interface OsvRange {
  type: "SEMVER" | "ECOSYSTEM" | "GIT" | string;
  events: OsvEvent[];
}

export interface OsvAffected {
  package?: { name: string; ecosystem: string; purl?: string };
  ranges?: OsvRange[];
  versions?: string[];
  database_specific?: Record<string, unknown>;
}

/** Subconjunto del esquema OSV que usa el motor (https://ossf.github.io/osv-schema/). */
export interface OsvVulnerability {
  id: string;
  aliases?: string[];
  related?: string[];
  summary?: string;
  details?: string;
  published?: string;
  modified?: string;
  withdrawn?: string;
  severity?: { type: string; score: string }[];
  affected?: OsvAffected[];
  references?: { type?: string; url: string }[];
  database_specific?: Record<string, unknown> & { cwe_ids?: string[] };
}

export interface VulnSource {
  /** Devuelve, para cada consulta y en el mismo orden, los IDs de vulnerabilidades. */
  queryBatch(queries: PackageQuery[]): Promise<string[][]>;
  getVulnerability(id: string): Promise<OsvVulnerability | null>;
  /** Opcional: todos los avisos de un paquete (para calcular qué versiones son seguras). */
  queryPackage?(name: string, ecosystem: Ecosystem): Promise<OsvVulnerability[]>;
}

export interface CveInfo {
  id: string;
  description?: string;
  cvss?: number;
  cvssVector?: string;
  cvssVersion?: string;
  /** Tipos de falla (CWE-79…), si la fuente los trae. */
  cwes?: string[];
  /** Quién aportó el puntaje dentro de la fuente ("cisa-adp", "cve-cna"…). */
  scoredBy?: string;
}

export interface CveEnricher {
  getCve(cveId: string): Promise<CveInfo | null>;
}

/** Catálogo CISA KEV: qué CVE se están explotando activamente. */
export interface KevSource {
  lookup(cves: string[]): Promise<Map<string, KevEntry>>;
}

/** FIRST EPSS: probabilidad de explotación por CVE (en lote). */
export interface EpssSource {
  scores(cves: string[]): Promise<Map<string, EpssScore>>;
}

/** Exploits públicos por CVE (Metasploit, Exploit-DB). */
export interface ExploitSource {
  find(cves: string[]): Promise<Map<string, ExploitRef[]>>;
}

/** Datos del registro sobre un paquete. */
export interface PackageInfo {
  /** Versiones publicadas (sin las retiradas/yanked). */
  versions: string[];
  /** Versión → mensaje de deprecación del autor (npm). */
  deprecated: Record<string, string>;
  /** Versión retirada → motivo (vacío si no lo dio). PyPI, crates.io, RubyGems, pub.dev… */
  yanked: Record<string, string>;
}

export interface RegistrySource {
  /** Versiones publicadas (sin las retiradas/yanked). null si el paquete no existe. */
  listVersions(ecosystem: Ecosystem, name: string): Promise<string[] | null>;
  /** Versiones con su estado (deprecada, retirada). Opcional: sin él no hay alertas del registro. */
  packageInfo?(ecosystem: Ecosystem, name: string): Promise<PackageInfo | null>;
}

/** Un paquete del grafo resuelto (deps.dev). El índice 0 es el propio paquete consultado. */
export interface GraphNodeInfo {
  name: string;
  version: string;
}

export interface ResolvedGraph {
  nodes: GraphNodeInfo[];
  /** Aristas por índice de nodo, con el requisito que declaró el padre. */
  edges: { from: number; to: number; requirement: string }[];
}

/**
 * Grafo de dependencias ya resuelto de un paquete publicado (docs/planificacion/PLAN_AMPLIACION.md §7,
 * fuente deps.dev). Sirve para conocer las transitivas cuando no hay lockfile (Maven, Gradle…).
 */
export interface DependencyGraphSource {
  /** null si la fuente no conoce ese paquete o no resuelve ese ecosistema. */
  dependencies(ecosystem: Ecosystem, name: string, version: string): Promise<ResolvedGraph | null>;
}

/** Ciclo de vida de una versión mayor o menor (endoflife.date). */
export interface LifecycleRelease {
  /** Nombre del ciclo: "3.2", "18", "1.9.3". */
  name: string;
  /** Nombre en código ("Bookworm", "Jammy Jellyfish"), si lo tiene. */
  codename?: string;
  isEol: boolean;
  /** Fecha ISO de fin de soporte (pasada o futura), si se conoce. */
  eolFrom: string | null;
  /** Última versión publicada del ciclo. */
  latest?: string;
}

export interface LifecycleProduct {
  /** Identificador en endoflife.date ("django"). */
  id: string;
  /** Nombre para mostrar ("Django"). */
  label: string;
  /** Ciclos, del más nuevo al más antiguo. */
  releases: LifecycleRelease[];
}

/** Fin de soporte de runtimes y frameworks (endoflife.date). */
export interface LifecycleSource {
  /** Producto al que corresponde un Package URL ("pkg:pypi/django"), o null. */
  productForPurl(purl: string): Promise<string | null>;
  product(id: string): Promise<LifecycleProduct | null>;
}

/** Metadatos de una versión publicada: licencias y salud de su repositorio (deps.dev). */
export interface PackageMetadata {
  /** Expresiones SPDX ("MIT", "Apache-2.0 OR MIT"); vacío si se desconoce. */
  licenses: string[];
  /** Repositorio de origen y su OpenSSF Scorecard, si deps.dev lo conoce. */
  scorecard?: {
    repo: string;
    /** Nota global 0–10. */
    score: number;
    date: string;
    /** Nota del chequeo "Maintained" (0–10, -1 si no aplica). */
    maintained?: number;
  };
}

export interface PackageMetadataSource {
  /** null si la fuente no conoce ese paquete o no cubre ese ecosistema. */
  metadata(ecosystem: Ecosystem, name: string, version: string): Promise<PackageMetadata | null>;
}

export interface Cache {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}
