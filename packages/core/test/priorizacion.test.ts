import { describe, expect, it, vi } from "vitest";
import { applyNvd, applyVulnrichment, buildFinding } from "../src/analysis/analyze.js";
import { priorityOf, riskOfPriority } from "../src/analysis/priority.js";
import type { ScanReport, Vulnerability } from "../src/domain/types.js";
import { scanProject, type ScanSources } from "../src/scan.js";
import { EpssClient } from "../src/sources/exploitation/epss-client.js";
import {
  ExploitsClient,
  indexExploitDb,
  indexMetasploit,
  parseCsv,
} from "../src/sources/exploitation/exploits-client.js";
import { KevClient } from "../src/sources/exploitation/kev-client.js";
import { VulnrichmentClient, vulnrichmentPath } from "../src/sources/exploitation/vulnrichment-client.js";
import { MemoryCache } from "../src/sources/http.js";
import type { OsvVulnerability, PackageQuery, VulnSource } from "../src/sources/ports.js";

const base: Vulnerability = {
  id: "CVE-1",
  aliases: ["CVE-1"],
  summary: "",
  severity: "high",
  severitySource: "osv-label",
  fixedIn: [],
  references: [],
};

describe("Modelo de prioridad P0–P6 (§9)", () => {
  it.each([
    [{ malicious: true, severity: "unknown" }, "P0", "red"],
    [{ kev: { dateAdded: "2024-01-01" }, severity: "low" }, "P1", "red"],
    [{ severity: "critical", epss: { score: 0.5, percentile: 0.9, date: "" } }, "P2", "red"],
    [{ severity: "high", exploits: [{ source: "exploit-db", name: "x", url: "u" }] }, "P2", "red"],
    [{ severity: "high" }, "P3", "red"],
    [{ severity: "medium", epss: { score: 0.2, percentile: 0.9, date: "" } }, "P4", "red"],
    [{ severity: "medium", epss: { score: 0.05, percentile: 0.5, date: "" } }, "P5", "yellow"],
    [{ severity: "unknown" }, "P5", "yellow"],
    [{ severity: "low" }, "P6", "green"],
  ] as const)("%o → %s (%s)", (over, priority, risk) => {
    const p = priorityOf({ ...base, ...over } as Vulnerability);
    expect(p).toBe(priority);
    expect(riskOfPriority(p)).toBe(risk);
  });

  it("el umbral de EPSS es configurable", () => {
    const v = {
      ...base,
      severity: "medium",
      epss: { score: 0.05, percentile: 0, date: "" },
    } as Vulnerability;
    expect(priorityOf(v)).toBe("P5");
    expect(priorityOf(v, 0.01)).toBe("P4");
  });
});

describe("Precedencia del CVSS: NVD > Vulnrichment > OSV (§5)", () => {
  it("Vulnrichment gana a OSV, con su origen en la trazabilidad", () => {
    const v = applyVulnrichment(
      { ...base, cvss: 5, severity: "medium", severitySource: "osv-cvss", provenance: { cvss: "osv" } },
      { id: "CVE-1", cvss: 9.8, scoredBy: "cisa-adp", cwes: ["CWE-79"] },
    );
    expect(v).toMatchObject({
      cvss: 9.8,
      severity: "critical",
      severitySource: "vulnrichment",
      cwes: ["CWE-79"],
      provenance: { cvss: "cisa-adp", cwe: "cisa-adp" },
    });
  });

  it("nunca pisa el CVSS de NVD ni un CWE que ya venía del aviso", () => {
    const nvd = applyNvd({ ...base, cwes: ["CWE-1321"] }, { id: "CVE-1", cvss: 7.5 });
    const v = applyVulnrichment(nvd, { id: "CVE-1", cvss: 9.8, cwes: ["CWE-79"] });
    expect(v.cvss).toBe(7.5);
    expect(v.severitySource).toBe("nvd");
    expect(v.cwes).toEqual(["CWE-1321"]);
  });
});

// ---------- Escaneo con las fuentes de priorización ----------

const adv = (id: string, cve: string, pkg: string, severity: string): OsvVulnerability => ({
  id,
  aliases: [cve],
  summary: `${pkg} ${severity}`,
  database_specific: { severity },
  affected: [
    {
      package: { name: pkg, ecosystem: "npm" },
      ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "9.0.0" }] }],
    },
  ],
});
const DB: Record<string, OsvVulnerability[]> = {
  "alto@1.0.0": [adv("GHSA-a", "CVE-2024-0001", "alto", "HIGH")],
  "critico@1.0.0": [adv("GHSA-c", "CVE-2024-0002", "critico", "CRITICAL")],
  "medio@1.0.0": [adv("GHSA-m", "CVE-2024-0003", "medio", "MODERATE")],
  "bajo@1.0.0": [adv("GHSA-b", "CVE-2024-0004", "bajo", "LOW")],
};
const osv: VulnSource = {
  queryBatch: async (qs: PackageQuery[]) =>
    qs.map((q) => (DB[`${q.name}@${q.version}`] ?? []).map((v) => v.id)),
  getVulnerability: async (id) =>
    Object.values(DB)
      .flat()
      .find((v) => v.id === id) ?? null,
};
const files = new Map([
  [
    "package.json",
    JSON.stringify({ dependencies: { alto: "1.0.0", critico: "1.0.0", medio: "1.0.0", bajo: "1.0.0" } }),
  ],
  [
    "package-lock.json",
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { alto: "1.0.0", critico: "1.0.0", medio: "1.0.0", bajo: "1.0.0" } },
        ...Object.fromEntries(
          ["alto", "critico", "medio", "bajo"].map((n) => [`node_modules/${n}`, { version: "1.0.0" }]),
        ),
      },
    }),
  ],
]);
const run = (extra: Partial<ScanSources> = {}, opts = {}) =>
  scanProject(
    files,
    { osv, ...extra },
    { target: { name: "p", source: "upload" }, remediation: false, health: false, ...opts },
  );

const order = (r: ScanReport) => r.findings.map((f) => `${f.dependency.name}:${f.priority}:${f.risk}`);

const prioridad: Partial<ScanSources> = {
  kev: {
    lookup: async (c) =>
      new Map(
        c.filter((x) => x === "CVE-2024-0001").map((x) => [x, { dateAdded: "2024-05-01", ransomware: true }]),
      ),
  },
  epss: {
    scores: async (c) =>
      new Map(
        c
          .filter((x) => x === "CVE-2024-0003")
          .map((x) => [x, { score: 0.42, percentile: 0.97, date: "2026-12-13" }]),
      ),
  },
  exploits: { find: async () => new Map() },
};

describe("Escaneo con KEV, EPSS y exploits", () => {
  it("sin estas fuentes, el resultado es el de siempre (crítica, alta, media, baja)", async () => {
    const r = await run();
    expect(order(r)).toEqual(["critico:P3:red", "alto:P3:red", "medio:P5:yellow", "bajo:P6:green"]);
    expect(r.sourcesStatus).toMatchObject({
      kev: "disabled",
      epss: "disabled",
      exploits: "disabled",
      vulnrichment: "disabled",
    });
    expect(r.summary.kev).toBeUndefined();
  });

  it("con ellas: la explotada (KEV) sube a P1 y la media con EPSS alto pasa a rojo (P4)", async () => {
    const r = await run(prioridad);
    expect(order(r)).toEqual(["alto:P1:red", "critico:P3:red", "medio:P4:red", "bajo:P6:green"]);
    const alto = r.findings[0]!.vulnerabilities[0]!;
    expect(alto.kev).toEqual({ dateAdded: "2024-05-01", ransomware: true });
    expect(alto.provenance).toMatchObject({ kev: "cisa-kev" });
    expect(r.findings[2]!.vulnerabilities[0]!.epss?.score).toBe(0.42);
    expect(r.summary).toMatchObject({ kev: 1, exploits: 0, risk: "red" });
    // La severidad no cambia: KEV y EPSS priorizan, no recalifican.
    expect(r.summary.bySeverity).toEqual({ critical: 1, high: 1, medium: 1, low: 1, unknown: 0 });
  });

  it("con prioritize: false no se consultan", async () => {
    const lookup = vi.fn(async () => new Map());
    const r = await run({ kev: { lookup } }, { prioritize: false });
    expect(lookup).not.toHaveBeenCalled();
    expect(r.sourcesStatus?.kev).toBe("disabled");
  });

  it("si una fuente cae, el escaneo termina igual y la marca como no disponible", async () => {
    const r = await run({
      ...prioridad,
      epss: { scores: async () => Promise.reject(new Error("503")) },
      vulnrichment: { getCve: async () => Promise.reject(new Error("caído")) },
    });
    expect(r.sourcesStatus).toMatchObject({ epss: "unavailable", vulnrichment: "unavailable", kev: "ok" });
    expect(order(r)[0]).toBe("alto:P1:red"); // KEV sí llegó
    expect(r.warnings.some((w) => w.startsWith("epss:"))).toBe(true);
  });

  it("Vulnrichment completa el CVSS que falta (solo donde NVD no lo dio)", async () => {
    const getCve = vi.fn(async (id: string) =>
      id === "CVE-2024-0004" ? { id, cvss: 9.1, scoredBy: "cisa-adp" } : null,
    );
    const r = await run({ vulnrichment: { getCve } });
    const bajo = r.findings.find((f) => f.dependency.name === "bajo")!;
    expect(bajo.vulnerabilities[0]).toMatchObject({
      cvss: 9.1,
      severity: "critical",
      severitySource: "vulnrichment",
    });
    expect(getCve).toHaveBeenCalledTimes(4); // una por CVE, ninguna con CVSS de NVD
  });
});

// ---------- Clientes ----------

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

describe("KevClient", () => {
  it("descarga el catálogo una vez y lo guarda compacto", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      json({
        vulnerabilities: [
          {
            cveID: "CVE-1",
            dateAdded: "2024-01-01",
            dueDate: "2024-01-22",
            knownRansomwareCampaignUse: "Known",
          },
          { cveID: "CVE-2", dateAdded: "2024-02-01", knownRansomwareCampaignUse: "Unknown" },
        ],
      }),
    );
    const kev = new KevClient({ fetchImpl, cache: new MemoryCache() });
    const m = await kev.lookup(["CVE-1", "CVE-2", "CVE-3"]);
    expect(Object.fromEntries(m)).toEqual({
      "CVE-1": { dateAdded: "2024-01-01", dueDate: "2024-01-22", ransomware: true },
      "CVE-2": { dateAdded: "2024-02-01" },
    });
    await kev.lookup(["CVE-1"]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("EpssClient", () => {
  it("consulta en lotes y cachea también las CVE sin puntaje", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const cves = new URL(String(url)).searchParams.get("cve")!.split(",");
      return json({
        data: cves
          .filter((c) => c !== "CVE-9")
          .map((cve) => ({ cve, epss: "0.5", percentile: "0.9", date: "d" })),
      });
    });
    const epss = new EpssClient({ fetchImpl, cache: new MemoryCache(), batchSize: 2 });
    const m = await epss.scores(["CVE-1", "CVE-2", "CVE-9"]);
    expect(m.get("CVE-1")).toEqual({ score: 0.5, percentile: 0.9, date: "d" });
    expect(m.has("CVE-9")).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await epss.scores(["CVE-1", "CVE-9"]);
    expect(fetchImpl).toHaveBeenCalledTimes(2); // todo desde la caché
  });
});

describe("VulnrichmentClient", () => {
  it("calcula la ruta del registro en el repositorio", () => {
    expect(vulnrichmentPath("CVE-2024-21762")).toBe("2024/21xxx/CVE-2024-21762.json");
    expect(vulnrichmentPath("CVE-2021-0001")).toBe("2021/0xxx/CVE-2021-0001.json");
    expect(vulnrichmentPath("GHSA-x")).toBeNull();
  });

  it("prefiere el CVSS del ADP de CISA y, si falta, el del CNA", async () => {
    const rec = (adpMetrics: unknown[]) =>
      json({
        containers: {
          cna: {
            metrics: [{ cvssV3_1: { baseScore: 6.1, vectorString: "CVSS:3.1/AV:N" } }],
            problemTypes: [{ descriptions: [{ cweId: "CWE-79" }] }],
          },
          adp: [{ providerMetadata: { shortName: "CISA-ADP" }, metrics: adpMetrics }],
        },
      });
    const conAdp = new VulnrichmentClient({
      fetchImpl: vi.fn().mockResolvedValue(rec([{ cvssV3_1: { baseScore: 9.8 } }])),
    });
    expect(await conAdp.getCve("CVE-2024-0001")).toMatchObject({
      cvss: 9.8,
      scoredBy: "cisa-adp",
      cwes: ["CWE-79"],
    });
    const soloCna = new VulnrichmentClient({ fetchImpl: vi.fn().mockResolvedValue(rec([{ other: {} }])) });
    expect(await soloCna.getCve("CVE-2024-0001")).toMatchObject({ cvss: 6.1, scoredBy: "cve-cna" });
  });
});

describe("Exploits públicos", () => {
  it("lee el CSV de Exploit-DB con comillas y varias CVE por fila", () => {
    const csv =
      "id,file,description,codes\n" +
      '1,x.rb,"Log4Shell, RCE ""remoto""",CVE-2021-44228;OSVDB-1\n' +
      "2,y.txt,Otro,CVE-2021-44228;CVE-2021-45046\n";
    expect(parseCsv('a,"b,""c"""\n')).toEqual([["a", 'b,"c"']]);
    const idx = indexExploitDb(csv);
    expect(idx["CVE-2021-44228"]).toEqual([
      { source: "exploit-db", name: 'Log4Shell, RCE "remoto"', url: "https://www.exploit-db.com/exploits/1" },
      { source: "exploit-db", name: "Otro", url: "https://www.exploit-db.com/exploits/2" },
    ]);
    expect(idx["CVE-2021-45046"]).toHaveLength(1);
  });

  it("indexa los módulos de Metasploit por CVE (solo exploit y auxiliary)", () => {
    const idx = indexMetasploit({
      a: {
        name: "Log4Shell",
        fullname: "exploit/multi/http/log4shell",
        type: "exploit",
        references: ["CVE-2021-44228", "URL-x"],
      },
      b: { name: "Payload", fullname: "payload/x", type: "payload", references: ["CVE-2021-44228"] },
    });
    expect(idx).toEqual({
      "CVE-2021-44228": [
        {
          source: "metasploit",
          name: "Log4Shell",
          url: "https://www.rapid7.com/db/modules/exploit/multi/http/log4shell/",
        },
      ],
    });
  });

  it("Metasploit va antes que Exploit-DB y, si una fuente falla, se usa la otra", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("metasploit")
        ? new Response("error", { status: 500 })
        : new Response("id,description,codes\n7,PoC,CVE-2024-0001\n", { status: 200 }),
    );
    const x = new ExploitsClient({ fetchImpl });
    expect(Object.fromEntries(await x.find(["CVE-2024-0001", "CVE-2024-0002"]))).toEqual({
      "CVE-2024-0001": [{ source: "exploit-db", name: "PoC", url: "https://www.exploit-db.com/exploits/7" }],
    });
  });

  it("si fallan las dos, lanza el error (el escaneo la marca como no disponible)", async () => {
    const x = new ExploitsClient({ fetchImpl: vi.fn().mockResolvedValue(new Response("", { status: 400 })) });
    await expect(x.find(["CVE-1"])).rejects.toThrow("Metasploit ni Exploit-DB");
  });
});

describe("Severidad máxima con orden por prioridad", () => {
  it("una falla en KEV (alta) va primero, pero la severidad máxima sigue siendo la crítica", () => {
    const dep = {
      name: "x",
      ecosystem: "npm" as const,
      declared: "",
      resolved: "1.0.0",
      resolution: "lockfile" as const,
      direct: true,
      dev: false,
      path: ["x"],
      sourceFile: "package-lock.json",
    };
    const kevHigh = {
      ...base,
      id: "CVE-2024-0001",
      severity: "high" as const,
      kev: { dateAdded: "2024-01-01", ransomware: false },
    };
    const critical = { ...base, id: "CVE-2024-0002", severity: "critical" as const };
    const f = buildFinding(dep, [
      { vuln: critical, affected: [] },
      { vuln: kevHigh, affected: [] },
    ]);
    expect(f.vulnerabilities[0]!.id).toBe("CVE-2024-0001");
    expect(f.maxSeverity).toBe("critical");
  });
});
