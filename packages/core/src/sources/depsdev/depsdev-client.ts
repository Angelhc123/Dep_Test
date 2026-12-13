import type { Ecosystem } from "../../domain/types.js";
import { cached, httpJson } from "../http.js";
import type { Cache, DependencyGraphSource, ResolvedGraph } from "../ports.js";

/** Sistemas de deps.dev con grafo resuelto (GetDependencies). NuGet y Go no lo ofrecen. */
const SYSTEMS: Partial<Record<Ecosystem, string>> = {
  npm: "npm",
  PyPI: "pypi",
  Maven: "maven",
  "crates.io": "cargo",
};

export const DEPSDEV_URL = "https://api.deps.dev/v3";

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
export class DepsDevClient implements DependencyGraphSource {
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
}
