import type { Ecosystem } from "../../domain/types.js";
import { ecosystemPlugin } from "../../ecosystems/index.js";
import { cached } from "../http.js";
import type { Cache, RegistrySource } from "../ports.js";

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

  listVersions(ecosystem: Ecosystem, name: string): Promise<string[] | null> {
    const registry = ecosystemPlugin(ecosystem).registry;
    if (!registry) return Promise.resolve(null);
    return cached(this.opts.cache, `registry:${ecosystem}:${name}`, this.opts.cacheTtlSeconds ?? 3600, () =>
      registry.listVersions(name, { fetchImpl: this.opts.fetchImpl }),
    );
  }
}
