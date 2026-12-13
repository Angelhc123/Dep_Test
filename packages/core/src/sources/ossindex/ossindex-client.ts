import type { Ecosystem } from "../../domain/types.js";
import { ecosystemPlugin } from "../../ecosystems/index.js";
import { cached, httpJson } from "../http.js";
import type { Cache, OsvVulnerability, PackageQuery, VulnSource } from "../ports.js";

/**
 * Sonatype OSS Index: SOLO para los ecosistemas que OSV no cubre (CocoaPods). Requiere usuario
 * y token (gratis con registro); sin ellos no se crea el cliente. Cada informe se traduce al
 * formato de OSV, así el resto del motor (deduplicación, severidad, prioridad) no cambia.
 * Como OSS Index responde por versión y no da rangos, el aviso marca afectada exactamente la
 * versión consultada y no trae versión corregida.
 */
export const OSSINDEX_URL = "https://ossindex.sonatype.org/api/v3/component-report";

interface Report {
  coordinates?: string;
  vulnerabilities?: {
    id?: string;
    displayName?: string;
    title?: string;
    description?: string;
    cvssVector?: string;
    cve?: string;
    cwe?: string;
    reference?: string;
    externalReferences?: string[];
  }[];
}

export interface OssIndexOptions {
  user: string;
  token: string;
  cache?: Cache;
  cacheTtlSeconds?: number;
  fetchImpl?: typeof fetch;
  url?: string;
}

/** Package URL de una consulta: "pkg:cocoapods/AFNetworking@2.0.0". */
export function purlOf(q: PackageQuery): string {
  return `pkg:${ecosystemPlugin(q.ecosystem).purlType}/${encodeURIComponent(q.name)}@${encodeURIComponent(q.version)}`;
}

export class OssIndexClient implements VulnSource {
  private readonly details = new Map<string, OsvVulnerability>();

  constructor(private readonly opts: OssIndexOptions) {}

  async queryBatch(queries: PackageQuery[]): Promise<string[][]> {
    const out: string[][] = [];
    for (let i = 0; i < queries.length; i += 128) {
      const chunk = queries.slice(i, i + 128);
      const reports = await Promise.all(chunk.map((q) => this.report(q)));
      out.push(...reports);
    }
    return out;
  }

  private async report(q: PackageQuery): Promise<string[]> {
    const purl = purlOf(q);
    const report = await cached<Report | null>(
      this.opts.cache,
      `ossindex:${purl}`,
      this.opts.cacheTtlSeconds ?? 86_400,
      async () => {
        const res = await httpJson<Report[]>(this.opts.url ?? OSSINDEX_URL, {
          method: "POST",
          body: { coordinates: [purl] },
          headers: { Authorization: `Basic ${btoa(`${this.opts.user}:${this.opts.token}`)}` },
          fetchImpl: this.opts.fetchImpl,
        });
        return res?.[0] ?? null;
      },
    );
    return (report?.vulnerabilities ?? []).map((v) => {
      const id = v.cve ?? v.displayName ?? v.id ?? "ossindex-desconocido";
      const prev = this.details.get(id);
      const affected = {
        package: { ecosystem: ecosystemPlugin(q.ecosystem).osvName, name: q.name },
        versions: [q.version],
      };
      if (prev) {
        // Mismo aviso para otra versión consultada: se añade a las afectadas.
        const a = prev.affected?.find((x) => x.package?.name === q.name);
        if (a) a.versions = [...new Set([...(a.versions ?? []), q.version])];
        else prev.affected = [...(prev.affected ?? []), affected];
        return id;
      }
      this.details.set(id, {
        id,
        aliases: v.cve && v.cve !== id ? [v.cve] : [],
        summary: v.title ?? id,
        details: v.description ?? "",
        ...(v.cvssVector
          ? {
              severity: [
                { type: v.cvssVector.startsWith("CVSS:4") ? "CVSS_V4" : "CVSS_V3", score: v.cvssVector },
              ],
            }
          : {}),
        ...(v.cwe ? { database_specific: { cwe_ids: [v.cwe] } } : {}),
        references: [v.reference, ...(v.externalReferences ?? [])]
          .filter((u): u is string => Boolean(u))
          .map((url) => ({ type: "WEB", url })),
        affected: [affected],
      });
      return id;
    });
  }

  async getVulnerability(id: string): Promise<OsvVulnerability | null> {
    return this.details.get(id) ?? null;
  }

  /** Ecosistemas para los que este cliente es la fuente de descubrimiento. */
  static covers(ecosystem: Ecosystem): boolean {
    return ecosystemPlugin(ecosystem).discovery === "ossindex";
  }
}
