import { cached, httpJson } from "../http.js";
import type { Cache, LifecycleProduct, LifecycleSource } from "../ports.js";

/**
 * endoflife.date (API v1, gratis y sin clave): fechas de fin de soporte de runtimes y
 * frameworks. La relación paquete → producto sale de sus identificadores purl
 * (`/identifiers/purl`, ~140 KB), así no hay que mantener una tabla propia.
 */
export const ENDOFLIFE_URL = "https://endoflife.date/api/v1";

interface IdentifiersResponse {
  result?: { identifier?: string; product?: { name?: string } }[];
}

interface ProductResponse {
  result?: {
    name?: string;
    label?: string;
    releases?: {
      name?: string;
      codename?: string | null;
      isEol?: boolean;
      eolFrom?: string | null;
      latest?: { name?: string } | null;
    }[];
  };
}

export interface EndOfLifeOptions {
  cache?: Cache;
  /** Los ciclos cambian pocas veces al mes: 24 h por defecto. */
  cacheTtlSeconds?: number;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

/** "pkg:npm/%40angular/core" y "pkg:npm/@angular/core" se comparan igual (sin mayúsculas ni escapes). */
export function normalizePurl(purl: string): string {
  let s = purl.trim();
  try {
    s = decodeURIComponent(s);
  } catch {
    // se deja como está
  }
  return s.replace(/[?#].*$/, "").toLowerCase();
}

export class EndOfLifeClient implements LifecycleSource {
  private index?: Promise<Map<string, string>>;

  constructor(private readonly opts: EndOfLifeOptions = {}) {}

  private get ttl(): number {
    return this.opts.cacheTtlSeconds ?? 86_400;
  }

  private loadIndex(): Promise<Map<string, string>> {
    this.index ??= cached<[string, string][]>(this.opts.cache, "endoflife:purl", this.ttl, async () => {
      const res = await httpJson<IdentifiersResponse>(
        `${this.opts.baseUrl ?? ENDOFLIFE_URL}/identifiers/purl`,
        {
          fetchImpl: this.opts.fetchImpl,
          retries: 2,
        },
      );
      if (!res?.result) throw new Error("endoflife.date no devolvió identificadores");
      return res.result
        .filter((r) => r.identifier && r.product?.name)
        .map((r) => [normalizePurl(r.identifier!), r.product!.name!] as [string, string]);
    }).then((pairs) => new Map(pairs));
    // Si falla, el siguiente intento vuelve a pedirlo.
    this.index.catch(() => (this.index = undefined));
    return this.index;
  }

  async productForPurl(purl: string): Promise<string | null> {
    return (await this.loadIndex()).get(normalizePurl(purl)) ?? null;
  }

  async product(id: string): Promise<LifecycleProduct | null> {
    return cached(this.opts.cache, `endoflife:product:${id}`, this.ttl, async () => {
      const res = await httpJson<ProductResponse>(
        `${this.opts.baseUrl ?? ENDOFLIFE_URL}/products/${encodeURIComponent(id)}`,
        { fetchImpl: this.opts.fetchImpl, retries: 2 },
      );
      const r = res?.result;
      if (!r?.releases) return null;
      return {
        id: r.name ?? id,
        label: r.label ?? id,
        releases: r.releases
          .filter((x) => x.name)
          .map((x) => ({
            name: x.name!,
            isEol: Boolean(x.isEol),
            eolFrom: x.eolFrom ?? null,
            ...(x.latest?.name ? { latest: x.latest.name } : {}),
            ...(x.codename ? { codename: x.codename } : {}),
          })),
      };
    });
  }
}
