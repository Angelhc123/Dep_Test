import { describe, expect, it, vi } from "vitest";
import { shouldFail } from "../src/analysis/analyze.js";
import { registryAlerts } from "../src/analysis/health.js";
import type { Dependency } from "../src/domain/types.js";
import { renderText } from "../src/report/text.js";
import { MAX_HEALTH_PACKAGES, scanProject } from "../src/scan.js";
import type {
  OsvVulnerability,
  PackageInfo,
  PackageQuery,
  RegistrySource,
  VulnSource,
} from "../src/sources/ports.js";
import { MemoryCache } from "../src/sources/http.js";
import { RegistryClient } from "../src/sources/registry/registry-client.js";

/** OSV simulado: aviso por name@version. */
function fakeOsv(db: Record<string, OsvVulnerability[]>): VulnSource {
  return {
    queryBatch: async (qs: PackageQuery[]) =>
      qs.map((q) => (db[`${q.name}@${q.version}`] ?? []).map((v) => v.id)),
    getVulnerability: async (id) =>
      Object.values(db)
        .flat()
        .find((v) => v.id === id) ?? null,
  };
}

/** Aviso de malware tal como lo publica OSV (OpenSSF Malicious Packages): sin severidad. */
const malware: OsvVulnerability = {
  id: "MAL-2024-1234",
  aliases: ["GHSA-mal1-xxxx-yyyy"],
  summary: "Malicious code in expresss (npm)",
  affected: [{ package: { name: "expresss", ecosystem: "npm" }, versions: ["1.0.0"] }],
};
/** El mismo malware publicado también como GHSA: no debe contarse dos veces. */
const malwareGhsa: OsvVulnerability = {
  id: "GHSA-mal1-xxxx-yyyy",
  aliases: ["MAL-2024-1234"],
  summary: "Malicious Package in expresss",
  database_specific: { severity: "CRITICAL" },
  affected: [{ package: { name: "expresss", ecosystem: "npm" }, versions: ["1.0.0"] }],
};
const lodashVuln: OsvVulnerability = {
  id: "GHSA-p6mc-m468-83gw",
  aliases: ["CVE-2020-8203"],
  summary: "Prototype Pollution in lodash",
  database_specific: { severity: "HIGH" },
  affected: [
    {
      package: { name: "lodash", ecosystem: "npm" },
      ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.19" }] }],
    },
  ],
};

const lock = (deps: Record<string, string>) =>
  new Map([
    [
      "package.json",
      JSON.stringify({
        name: "demo",
        dependencies: Object.fromEntries(Object.keys(deps).map((n) => [n, "*"])),
      }),
    ],
    [
      "package-lock.json",
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { dependencies: Object.fromEntries(Object.keys(deps).map((n) => [n, "*"])) },
          ...Object.fromEntries(Object.entries(deps).map(([n, v]) => [`node_modules/${n}`, { version: v }])),
        },
      }),
    ],
  ]);

const target = { name: "demo", source: "upload" as const };

describe("Malware (avisos MAL- de OSV)", () => {
  const scan = () =>
    scanProject(
      lock({ expresss: "1.0.0", lodash: "4.17.15" }),
      { osv: fakeOsv({ "expresss@1.0.0": [malware, malwareGhsa], "lodash@4.17.15": [lodashVuln] }) },
      { target, remediation: false },
    );

  it("es un hallazgo de riesgo alto con el ID MAL- y va primero", async () => {
    const r = await scan();
    const f = r.findings[0]!;
    expect(f.dependency.name).toBe("expresss");
    expect(f.risk).toBe("red");
    expect(f.vulnerabilities).toHaveLength(1); // MAL- y GHSA deduplicados
    expect(f.vulnerabilities[0]).toMatchObject({ id: "MAL-2024-1234", malicious: true });
    expect(r.summary.risk).toBe("red");
  });

  it("aparece también como alerta crítica con el mismo ID, sin contarse en bySeverity", async () => {
    const r = await scan();
    expect(r.alerts).toEqual([
      expect.objectContaining({
        kind: "malware",
        level: "critical",
        id: "MAL-2024-1234",
        url: "https://osv.dev/vulnerability/MAL-2024-1234",
        dependency: { name: "expresss", ecosystem: "npm", version: "1.0.0", direct: true },
      }),
    ]);
    // Solo la falla de lodash cuenta como vulnerabilidad; el malware va aparte.
    expect(r.summary.bySeverity).toEqual({ critical: 0, high: 1, medium: 0, low: 0, unknown: 0 });
    expect(r.summary.malware).toBe(1);
    expect(r.summary.alerts).toBe(1);
  });

  it("hace fallar la CI con cualquier umbral salvo 'none'", async () => {
    const { summary } = await scan();
    expect(
      shouldFail(
        { ...summary, bySeverity: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 } },
        "critical",
      ),
    ).toBe(true);
    expect(shouldFail(summary, "none")).toBe(false);
  });

  it("el reporte de texto muestra la sección de alertas", async () => {
    const text = renderText(await scan());
    expect(text).toContain("Alertas de salud");
    expect(text).toContain("MAL-2024-1234");
  });
});

describe("Alertas del registro (deprecados y versiones retiradas)", () => {
  const dep = (name: string, version: string, direct = true): Dependency => ({
    name,
    ecosystem: "npm",
    declared: "",
    resolved: version,
    resolution: "lockfile",
    direct,
    dev: false,
    path: [name],
    sourceFile: "package-lock.json",
  });
  const info = (over: Partial<PackageInfo>): PackageInfo => ({
    versions: [],
    deprecated: {},
    yanked: {},
    ...over,
  });

  it("alerta solo sobre la versión instalada", () => {
    const i = info({ deprecated: { "2.88.2": "request has been deprecated" }, yanked: { "1.0.0": "rota" } });
    expect(registryAlerts(dep("request", "2.88.2"), i)).toEqual([
      expect.objectContaining({ kind: "deprecated", level: "warning", source: "registry:npm" }),
    ]);
    expect(registryAlerts(dep("request", "1.0.0"), i)).toEqual([
      expect.objectContaining({ kind: "yanked", level: "high", message: expect.stringContaining('"rota"') }),
    ]);
    expect(registryAlerts(dep("request", "3.0.0"), i)).toEqual([]);
    expect(registryAlerts(dep("request", "1.0.0"), null)).toEqual([]);
  });

  it("en el escaneo: alertas aparte, una por versión instalada, sin tocar bySeverity", async () => {
    const files = lock({ request: "2.88.2", lodash: "4.17.15" });
    const registry: RegistrySource = {
      listVersions: async () => [],
      packageInfo: vi.fn(async (_eco, name) =>
        name === "request" ? info({ versions: ["2.88.2"], deprecated: { "2.88.2": "usa fetch" } }) : info({}),
      ),
    };
    const r = await scanProject(
      files,
      { osv: fakeOsv({ "lodash@4.17.15": [lodashVuln] }), registry },
      { target, remediation: false },
    );
    expect(r.alerts?.map((a) => [a.kind, a.dependency?.name])).toEqual([["deprecated", "request"]]);
    expect(r.summary.bySeverity.high).toBe(1);
    expect(r.summary.risk).toBe("red"); // por lodash, no por la alerta
    expect(registry.packageInfo).toHaveBeenCalledTimes(2); // un paquete, una consulta
  });

  it("si el registro falla, el escaneo sigue y la fuente queda como no disponible", async () => {
    const registry: RegistrySource = {
      listVersions: async () => null,
      packageInfo: async () => Promise.reject(new Error("caído")),
    };
    const r = await scanProject(
      lock({ lodash: "4.17.15" }),
      { osv: fakeOsv({}), registry },
      { target, remediation: false },
    );
    expect(r.alerts).toEqual([]);
    expect(r.sourcesStatus?.registry).toBe("unavailable");
  });

  it("con health: false no consulta el registro", async () => {
    const registry: RegistrySource = { listVersions: async () => [], packageInfo: vi.fn(async () => null) };
    await scanProject(lock({ lodash: "4.17.15" }), { osv: fakeOsv({}), registry }, { target, health: false });
    expect(registry.packageInfo).not.toHaveBeenCalled();
  });

  it(`revisa como máximo ${MAX_HEALTH_PACKAGES} paquetes y lo avisa`, async () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_HEALTH_PACKAGES + 5 }, (_, i) => [`p${i}`, "1.0.0"]),
    );
    const registry: RegistrySource = { listVersions: async () => [], packageInfo: vi.fn(async () => null) };
    const r = await scanProject(lock(many), { osv: fakeOsv({}), registry }, { target, remediation: false });
    expect(registry.packageInfo).toHaveBeenCalledTimes(MAX_HEALTH_PACKAGES);
    expect(r.warnings.some((w) => w.includes(`${MAX_HEALTH_PACKAGES} de ${MAX_HEALTH_PACKAGES + 5}`))).toBe(
      true,
    );
  });
});

describe("RegistryClient.packageInfo", () => {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

  it("npm: lee el mensaje de deprecación de cada versión", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(json({ versions: { "1.0.0": {}, "1.1.0": { deprecated: "usar 2.x" } } }));
    expect(await new RegistryClient({ fetchImpl }).packageInfo("npm", "x")).toEqual({
      versions: ["1.0.0", "1.1.0"],
      deprecated: { "1.1.0": "usar 2.x" },
      yanked: {},
    });
  });

  it("PyPI: una versión es retirada si todos sus archivos lo están, con su motivo", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      json({
        releases: {
          "1.0.0": [{ yanked: false }],
          "2.0.0": [{ yanked: true, yanked_reason: "rompe Windows" }, { yanked: true }],
          "2.1.0": [{ yanked: true }, { yanked: false }],
          "3.0.0": [],
        },
      }),
    );
    const i = await new RegistryClient({ fetchImpl }).packageInfo("PyPI", "x");
    expect(i?.versions.sort()).toEqual(["1.0.0", "2.1.0", "3.0.0"]);
    expect(i?.yanked).toEqual({ "2.0.0": "rompe Windows" });
  });

  it("versiones y estado salen de una sola consulta cacheada", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ versions: { "1.0.0": {} } }));
    const client = new RegistryClient({ fetchImpl, cache: new MemoryCache() });
    await client.packageInfo("npm", "x");
    expect(await client.listVersions("npm", "x")).toEqual(["1.0.0"]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
