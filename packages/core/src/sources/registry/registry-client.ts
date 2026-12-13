import type { Ecosystem } from "../../domain/types.js";
import { ecosystemPlugin } from "../../ecosystems/index.js";
import { cached } from "../http.js";
import type { Cache, PackageInfo, RegistrySource } from "../ports.js";

export interface RegistryClientOptions {
  cache?: Cache;
  cacheTtlSeconds?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Lista las versiones publicadas en el registro de cada ecosistema (registry.npmjs.org,
 * pypi.org…), para estimar versiones sin lockfile y calcular versiones seguras.
 * La consulta concreta la implementa el plugin del ecosistema.
 */
export class RegistryClient implements RegistrySource {
  constructor(private readonly opts: RegistryClientOptions = {}) {}

  async listVersions(ecosystem: Ecosystem, name: string): Promise<string[] | null> {
    return (await this.packageInfo(ecosystem, name))?.versions ?? null;
  }

  /** Una sola consulta (y una entrada de caché) por paquete para versiones y estado. */
  packageInfo(ecosystem: Ecosystem, name: string): Promise<PackageInfo | null> {
    const registry = ecosystemPlugin(ecosystem).registry;
    if (!registry) return Promise.resolve(null);
    return cached(
      this.opts.cache,
      `registry:info:${ecosystem}:${name}`,
      this.opts.cacheTtlSeconds ?? 3600,
      () => registry.packageInfo(name, { fetchImpl: this.opts.fetchImpl }),
    );
  }
}
