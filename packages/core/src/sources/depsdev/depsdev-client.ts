import type { Ecosystem } from "../../domain/types.js";
import { cached, httpJson } from "../http.js";
import type {
  Cache,
  DependencyGraphSource,
  PackageMetadata,
  PackageMetadataSource,
  ResolvedGraph,
} from "../ports.js";

/** Sistemas de deps.dev con grafo resuelto (GetDependencies). NuGet y Go no lo ofrecen. */
const SYSTEMS: Partial<Record<Ecosystem, string>> = {
  npm: "npm",
  PyPI: "pypi",
  Maven: "maven",
  "crates.io": "cargo",
};

/** Sistemas con metadatos de versión (licencias y repositorio): GetVersion. */
const META_SYSTEMS: Partial<Record<Ecosystem, string>> = {
  ...SYSTEMS,
  Go: "go",
  NuGet: "nuget",
};

export const DEPSDEV_URL = "https://api.deps.dev/v3";

interface VersionResponse {
  licenses?: string[];
  relatedProjects?: { projectKey?: { id?: string }; relationType?: string }[];
}

interface ProjectResponse {
  scorecard?: { date?: string; overallScore?: number; checks?: { name?: string; score?: number }[] };
}

interface DepsDevResponse {
  nodes?: { versionKey?: { name?: string; version?: string }; relation?: string }[];
  edges?: { fromNode?: number; toNode?: number; requirement?: string }[];
  error?: string;
}

export interface DepsDevClientOptions {
  cache?: Cache;
  /** Un grafo publicado no cambia: 7 días por defecto. */
  cacheTtlSeconds?: number;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

/**
 * deps.dev (Google Open Source Insights): grafo de dependencias ya resuelto de un paquete
 * publicado, tal como lo instalaría su gestor. No necesita clave.
 */
export class DepsDevClient implements DependencyGraphSource, PackageMetadataSource {
  constructor(private readonly opts: DepsDevClientOptions = {}) {}

  supports(ecosystem: Ecosystem): boolean {
    return ecosystem in SYSTEMS;
  }

  async dependencies(ecosystem: Ecosystem, name: string, version: string): Promise<ResolvedGraph | null> {
    const system = SYSTEMS[ecosystem];
    if (!system) return null;
    const key = `depsdev:deps:${system}:${name}@${version}`;
    return cached(this.opts.cache, key, this.opts.cacheTtlSeconds ?? 7 * 86_400, async () => {
      const url = `${this.opts.baseUrl ?? DEPSDEV_URL}/systems/${system}/packages/${encodeURIComponent(
        name,
      )}/versions/${encodeURIComponent(version)}:dependencies`;
      const res = await httpJson<DepsDevResponse>(url, { fetchImpl: this.opts.fetchImpl, retries: 2 });
      if (!res?.nodes?.length) return null;
      return {
        nodes: res.nodes.map((n) => ({
          name: n.versionKey?.name ?? "",
          version: n.versionKey?.version ?? "",
        })),
        edges: (res.edges ?? []).map((e) => ({
          from: e.fromNode ?? 0,
          to: e.toNode ?? 0,
          requirement: e.requirement ?? "",
        })),
      };
    });
  }

  /** Licencias de la versión y OpenSSF Scorecard de su repositorio de origen. */
  async metadata(ecosystem: Ecosystem, name: string, version: string): Promise<PackageMetadata | null> {
    const system = META_SYSTEMS[ecosystem];
    if (!system) return null;
    const base = this.opts.baseUrl ?? DEPSDEV_URL;
    const ttl = this.opts.cacheTtlSeconds ?? 7 * 86_400;
    const info = await cached(this.opts.cache, `depsdev:version:${system}:${name}@${version}`, ttl, () =>
      httpJson<VersionResponse>(
        `${base}/systems/${system}/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`,
        { fetchImpl: this.opts.fetchImpl, retries: 2 },
      ),
    );
    if (!info) return null;
    const repo = info.relatedProjects?.find((p) => p.relationType === "SOURCE_REPO")?.projectKey?.id;
    const out: PackageMetadata = { licenses: (info.licenses ?? []).filter((l) => l && l !== "non-standard") };
    if (!repo) return out;
    const project = await cached(this.opts.cache, `depsdev:project:${repo}`, ttl, () =>
      httpJson<ProjectResponse>(`${base}/projects/${encodeURIComponent(repo)}`, {
        fetchImpl: this.opts.fetchImpl,
        retries: 2,
      }),
    );
    const sc = project?.scorecard;
    if (sc && typeof sc.overallScore === "number") {
      const maintained = sc.checks?.find((c) => c.name === "Maintained")?.score;
      out.scorecard = {
        repo,
        score: sc.overallScore,
        date: (sc.date ?? "").slice(0, 10),
        ...(typeof maintained === "number" ? { maintained } : {}),
      };
    }
    return out;
  }
}
