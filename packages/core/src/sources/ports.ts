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
 * Grafo de dependencias ya resuelto de un paquete publicado (docs/PLAN_AMPLIACION.md §7,
 * fuente deps.dev). Sirve para conocer las transitivas cuando no hay lockfile (Maven, Gradle…).
 */
export interface DependencyGraphSource {
  /** null si la fuente no conoce ese paquete o no resuelve ese ecosistema. */
  dependencies(ecosystem: Ecosystem, name: string, version: string): Promise<ResolvedGraph | null>;
}

export interface Cache {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}
