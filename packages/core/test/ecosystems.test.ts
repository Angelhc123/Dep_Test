import { describe, expect, it } from "vitest";
import { normalizeVulnerability, applyNvd } from "../src/analysis/analyze.js";
import type { Dependency } from "../src/domain/types.js";
import { REPORT_VERSION } from "../src/domain/types.js";
import { ecosystemPlugin, ecosystemPlugins, pluginByOsvName } from "../src/ecosystems/index.js";
import { isManifestPath } from "../src/project/files.js";
import { scanProject } from "../src/scan.js";
import type { VulnSource } from "../src/sources/ports.js";
import { compareVersions, isStableVersion } from "../src/versions/index.js";

const dep = (
  ecosystem: Dependency["ecosystem"],
  name: string,
  extra: Partial<Dependency> = {},
): Dependency => ({
  name,
  ecosystem,
  declared: "",
  resolved: "1.0.0",
  resolution: "lockfile",
  direct: true,
  dev: false,
  path: [name],
  sourceFile: ecosystem === "npm" ? "package-lock.json" : "requirements.txt",
  ...extra,
});

describe("Registro de plugins de ecosistema", () => {
  it("cada plugin está registrado con su id, nombre OSV y tipo purl únicos", () => {
    const plugins = ecosystemPlugins();
    expect(plugins.map((p) => p.id)).toEqual([
      "npm",
      "PyPI",
      "Pub",
      "Go",
      "crates.io",
      "Packagist",
      "RubyGems",
      "Hex",
      "CRAN",
      "Julia",
      "Maven",
      "NuGet",
      "SwiftURL",
      "CocoaPods",
      "Hackage",
      "ConanCenter",
      "Bioconductor",
      "GitHub Actions",
    ]);
    for (const p of plugins) {
      expect(ecosystemPlugin(p.id)).toBe(p);
      expect(pluginByOsvName(p.osvName)).toBe(p);
    }
    expect(new Set(plugins.map((p) => p.purlType)).size).toBe(plugins.length);
  });

  it("falla de forma explícita con un ecosistema desconocido", () => {
    expect(() => ecosystemPlugin("Inventado" as Dependency["ecosystem"])).toThrow(/no soportado/);
    expect(pluginByOsvName("Inventado")).toBeUndefined();
  });

  it("cada manifiesto lo reconoce exactamente un plugin", () => {
    const casos = [
      "package.json",
      "web/package-lock.json",
      "npm-shrinkwrap.json",
      "requirements.txt",
      "requirements/dev.txt",
    ];
    for (const path of casos) {
      expect(ecosystemPlugins().filter((p) => p.isManifest(path))).toHaveLength(1);
      expect(isManifestPath(path)).toBe(true);
    }
    expect(isManifestPath("README.md")).toBe(false);
    expect(isManifestPath("node_modules/x/package.json")).toBe(false);
  });

  it("la fachada de versiones delega en el plugin correcto", () => {
    expect(compareVersions("npm", "1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("PyPI", "1.0rc1", "1.0")).toBeLessThan(0);
    expect(isStableVersion("npm", "2.0.0-beta.1")).toBe(false);
    expect(isStableVersion("PyPI", "2.0b1")).toBe(false);
    expect(isStableVersion("PyPI", "2.0.post1")).toBe(true);
  });

  it("cada plugin define sus comandos de remediación", () => {
    const npm = ecosystemPlugin("npm").remediation({
      dep: dep("npm", "lodash"),
      recommended: "4.17.21",
      newer: [],
    });
    expect(npm.commands[0]!.command).toBe("npm install lodash@4.17.21");
    const py = ecosystemPlugin("PyPI").remediation({
      dep: dep("PyPI", "django"),
      recommended: "4.2.3",
      newer: [],
    });
    expect(py.commands[0]!.command).toBe('pip install "django==4.2.3"');
    expect(py.snippet?.content).toBe("django==4.2.3");
  });

  it("PyPI normaliza nombres para cruzarlos con OSV; npm no", () => {
    expect(ecosystemPlugin("PyPI").normalizeName("Django_Rest.Framework")).toBe("django-rest-framework");
    expect(ecosystemPlugin("npm").normalizeName("@Scope/Pkg")).toBe("@Scope/Pkg");
  });
});

describe("Trazabilidad (provenance) y estado de las fuentes", () => {
  const osv = {
    id: "GHSA-x",
    aliases: ["CVE-2024-1"],
    severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }],
    database_specific: { cwe_ids: ["CWE-79"] },
    affected: [
      {
        package: { name: "lodash", ecosystem: "npm" },
        ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "2.0.0" }] }],
      },
    ],
  };

  it("registra que la vulnerabilidad, el CVSS y el CWE vienen de OSV", () => {
    const { vuln } = normalizeVulnerability(osv, dep("npm", "lodash"));
    expect(vuln.provenance).toEqual({ exists: "osv", fixed: "osv", cvss: "osv", cwe: "osv" });
  });

  it("al enriquecer con NVD solo cambia el origen del CVSS", () => {
    const { vuln } = normalizeVulnerability(osv, dep("npm", "lodash"));
    const enriched = applyNvd(vuln, { id: "CVE-2024-1", cvss: 5.3 });
    expect(enriched.provenance).toEqual({ exists: "osv", fixed: "osv", cvss: "nvd", cwe: "osv" });
  });

  it("el reporte declara su versión de formato y el estado de cada fuente", async () => {
    const osvSource: VulnSource = {
      queryBatch: async (q) => q.map(() => []),
      getVulnerability: async () => null,
    };
    const files = new Map([["requirements.txt", "requests==2.31.0\n"]]);
    const report = await scanProject(files, { osv: osvSource }, { target: { name: "t", source: "upload" } });
    expect(report.reportVersion).toBe(REPORT_VERSION);
    expect(report.sourcesStatus).toEqual({
      osv: "ok",
      nvd: "disabled",
      registry: "disabled",
      depsDev: "disabled",
      ossIndex: "disabled",
      endOfLife: "disabled",
      // Fuentes de priorización (Fase 2): sin configurar, desactivadas.
      vulnrichment: "disabled",
      kev: "disabled",
      epss: "disabled",
      exploits: "disabled",
    });
  });

  it("marca NVD como no disponible si fallan todas sus consultas", async () => {
    const osvSource: VulnSource = {
      queryBatch: async (q) => q.map(() => ["GHSA-x"]),
      getVulnerability: async () => osv,
    };
    const files = new Map([
      [
        "package-lock.json",
        JSON.stringify({
          lockfileVersion: 3,
          packages: { "": {}, "node_modules/lodash": { version: "1.0.0" } },
        }),
      ],
    ]);
    const nvd = { getCve: async () => Promise.reject(new Error("429")) };
    const report = await scanProject(
      files,
      { osv: osvSource, nvd },
      { target: { name: "t", source: "upload" }, enrichNvd: true, remediation: false },
    );
    expect(report.findings).toHaveLength(1);
    expect(report.sourcesStatus?.nvd).toBe("unavailable");
  });
});
