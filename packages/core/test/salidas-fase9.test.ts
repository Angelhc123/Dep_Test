import { describe, expect, it } from "vitest";
import { parseVex, vexFor } from "../src/analysis/vex.js";
import type { Dependency } from "../src/domain/types.js";
import { readSbom } from "../src/parsers/sbom.js";
import { isManifestPath, isProjectFile } from "../src/project/files.js";
import { fromPurl, packageUrl, parsePurl } from "../src/report/purl.js";
import { renderSarif } from "../src/report/sarif.js";
import { renderCycloneDx, renderOpenVex, renderSpdx } from "../src/report/sbom.js";
import { resolveProject } from "../src/resolver/resolve.js";
import { scanProject } from "../src/scan.js";
import type { OsvVulnerability, VulnSource } from "../src/sources/ports.js";

const files = (entries: Record<string, string>) => new Map(Object.entries(entries));
const FIXED = { uuid: "00000000-0000-4000-8000-000000000000", timestamp: "2026-12-13T00:00:00.000Z" };

const LOCK = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    "": { dependencies: { express: "^4.17.0" }, devDependencies: { "@types/node": "^20.0.0" } },
    "node_modules/express": { version: "4.17.1", dependencies: { qs: "6.7.0" } },
    "node_modules/qs": { version: "6.7.0" },
    "node_modules/@types/node": { version: "20.1.0", dev: true },
  },
});

const vuln = (id: string, alias: string, pkg: string, fixed: string, score: string): OsvVulnerability => ({
  id,
  aliases: [alias],
  summary: `Falla de prueba en ${pkg}`,
  severity: [{ type: "CVSS_V3", score }],
  database_specific: { cwe_ids: ["CWE-1321"] },
  references: [{ url: `https://example.test/${id}` }],
  affected: [
    {
      package: { ecosystem: "npm", name: pkg },
      ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed }] }],
    },
  ],
});

const ADVISORIES: Record<string, OsvVulnerability> = {
  "GHSA-hrpp-h998-j3pp": vuln(
    "GHSA-hrpp-h998-j3pp",
    "CVE-2022-24999",
    "qs",
    "6.7.3",
    "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H",
  ),
  "GHSA-rv95-896h-c2vc": vuln(
    "GHSA-rv95-896h-c2vc",
    "CVE-2024-29041",
    "express",
    "4.19.2",
    "CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:U/C:L/I:L/A:N",
  ),
};
const osv: VulnSource = {
  queryBatch: async (qs) =>
    qs.map((q) =>
      q.name === "qs" ? ["GHSA-hrpp-h998-j3pp"] : q.name === "express" ? ["GHSA-rv95-896h-c2vc"] : [],
    ),
  getVulnerability: async (id) => ADVISORIES[id] ?? null,
};
const scan = (extra: Record<string, string> = {}) =>
  scanProject(
    files({ "package-lock.json": LOCK, ...extra }),
    { osv },
    {
      target: { name: "demo", source: "upload" },
      remediation: false,
      health: false,
    },
  );

describe("Fase 9: Package URL", () => {
  it("construye y lee purl de cada ecosistema", () => {
    const cases: [Pick<Dependency, "ecosystem" | "name">, string, string][] = [
      [{ ecosystem: "npm", name: "@angular/core" }, "15.0.0", "pkg:npm/%40angular/core@15.0.0"],
      [
        { ecosystem: "Maven", name: "org.apache.logging.log4j:log4j-core" },
        "2.14.1",
        "pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1",
      ],
      [{ ecosystem: "PyPI", name: "Django_Rest.Framework" }, "3.0", "pkg:pypi/django-rest-framework@3.0"],
      [
        { ecosystem: "Go", name: "github.com/gin-gonic/gin" },
        "1.7.0",
        "pkg:golang/github.com/gin-gonic/gin@1.7.0",
      ],
      [
        { ecosystem: "GitHub Actions", name: "actions/checkout" },
        "4",
        "pkg:githubactions/actions/checkout@4",
      ],
    ];
    for (const [dep, version, purl] of cases) {
      expect(packageUrl({ ...dep, resolved: version })).toBe(purl);
      const back = fromPurl(purl)!;
      expect(back.ecosystem).toBe(dep.ecosystem);
      expect(back.version).toBe(version);
    }
    expect(fromPurl("pkg:npm/%40angular/core@15.0.0")?.name).toBe("@angular/core");
    expect(fromPurl("pkg:maven/org.a/b@1")?.name).toBe("org.a:b");
    expect(parsePurl("pkg:maven/org.a/b@1.0?type=jar#src")).toEqual({
      type: "maven",
      namespace: "org.a",
      name: "b",
      version: "1.0",
    });
    expect(fromPurl("pkg:deb/debian/openssl@1.1")).toBeNull();
  });
});

describe("Fase 9: SARIF, CycloneDX, SPDX y OpenVEX", () => {
  it("SARIF 2.1.0: una regla por falla, un resultado por dependencia, huella estable", async () => {
    const sarif = JSON.parse(renderSarif(await scan()));
    expect(sarif.version).toBe("2.1.0");
    const run = sarif.runs[0];
    expect(run.tool.driver.name).toBe("DepScan");
    expect(run.tool.driver.rules.map((r: { id: string }) => r.id).sort()).toEqual([
      "CVE-2022-24999",
      "CVE-2024-29041",
    ]);
    const qs = run.tool.driver.rules.find((r: { id: string }) => r.id === "CVE-2022-24999");
    expect(qs.properties["security-severity"]).toBe("7.5");
    expect(qs.properties.tags).toContain("npm");
    expect(run.results).toHaveLength(2);
    const r = run.results.find((x: { ruleId: string }) => x.ruleId === "CVE-2022-24999");
    expect(r.level).toBe("error");
    expect(r.locations[0].physicalLocation.artifactLocation.uri).toBe("package-lock.json");
    expect(r.message.text).toContain("qs@6.7.0 (npm, transitiva (express > qs))");
    expect(r.partialFingerprints["depscan/v1"]).toBe("npm|qs|6.7.0|CVE-2022-24999");
    expect(run.tool.driver.rules[r.ruleIndex].id).toBe("CVE-2022-24999");
  });

  it("CycloneDX 1.6: componentes únicos, grafo y vulnerabilidades con a quién afectan", async () => {
    const bom = JSON.parse(renderCycloneDx(await scan(), FIXED));
    expect(bom).toMatchObject({
      bomFormat: "CycloneDX",
      specVersion: "1.6",
      serialNumber: `urn:uuid:${FIXED.uuid}`,
    });
    expect(bom.components.map((c: { purl: string; scope: string }) => `${c.purl} ${c.scope}`)).toEqual([
      "pkg:npm/%40types/node@20.1.0 optional",
      "pkg:npm/express@4.17.1 required",
      "pkg:npm/qs@6.7.0 required",
    ]);
    const deps = Object.fromEntries(
      bom.dependencies.map((d: { ref: string; dependsOn: string[] }) => [d.ref, d.dependsOn]),
    );
    expect(deps["depscan:demo"].sort()).toEqual(["pkg:npm/%40types/node@20.1.0", "pkg:npm/express@4.17.1"]);
    expect(deps["pkg:npm/express@4.17.1"]).toEqual(["pkg:npm/qs@6.7.0"]);
    const v = bom.vulnerabilities.find((x: { id: string }) => x.id === "CVE-2022-24999");
    expect(v).toMatchObject({
      source: { name: "NVD" },
      references: [{ id: "GHSA-hrpp-h998-j3pp" }],
      ratings: [{ score: 7.5, severity: "high", method: "CVSSv31" }],
      cwes: [1321],
      affects: [{ ref: "pkg:npm/qs@6.7.0" }],
      analysis: { state: "exploitable" },
    });
  });

  it("SPDX 2.3: paquete raíz, purl en externalRefs y relaciones (incluida la de desarrollo)", async () => {
    const doc = JSON.parse(renderSpdx(await scan(), FIXED));
    expect(doc).toMatchObject({
      spdxVersion: "SPDX-2.3",
      dataLicense: "CC0-1.0",
      SPDXID: "SPDXRef-DOCUMENT",
    });
    expect(doc.creationInfo).toEqual({ created: "2026-12-13T00:00:00Z", creators: ["Tool: DepScan-0.1.0"] });
    expect(doc.packages).toHaveLength(4);
    const id = (name: string) => doc.packages.find((p: { name: string }) => p.name === name).SPDXID;
    expect(doc.packages.find((p: { name: string }) => p.name === "qs").externalRefs).toEqual([
      { referenceCategory: "PACKAGE-MANAGER", referenceType: "purl", referenceLocator: "pkg:npm/qs@6.7.0" },
    ]);
    const rel = doc.relationships.map(
      (r: { spdxElementId: string; relationshipType: string; relatedSpdxElement: string }) =>
        `${r.spdxElementId} ${r.relationshipType} ${r.relatedSpdxElement}`,
    );
    expect(rel).toEqual(
      expect.arrayContaining([
        "SPDXRef-DOCUMENT DESCRIBES SPDXRef-Package-0",
        `SPDXRef-Package-0 DEPENDS_ON ${id("express")}`,
        `${id("express")} DEPENDS_ON ${id("qs")}`,
        `${id("@types/node")} DEV_DEPENDENCY_OF SPDXRef-Package-0`,
      ]),
    );
  });

  it("OpenVEX: plantilla en under_investigation con el purl de cada paquete", async () => {
    const vex = JSON.parse(renderOpenVex(await scan(), FIXED));
    expect(vex["@context"]).toBe("https://openvex.dev/ns/v0.2.0");
    expect(vex.statements).toContainEqual({
      vulnerability: { name: "CVE-2022-24999", aliases: ["GHSA-hrpp-h998-j3pp"] },
      products: [{ "@id": "pkg:npm/qs@6.7.0" }],
      status: "under_investigation",
    });
  });
});

describe("Fase 9: VEX como entrada", () => {
  const OPENVEX = JSON.stringify({
    "@context": "https://openvex.dev/ns/v0.2.0",
    statements: [
      {
        vulnerability: { name: "GHSA-hrpp-h998-j3pp" },
        products: [{ "@id": "pkg:npm/qs" }],
        status: "not_affected",
        justification: "vulnerable_code_not_in_execute_path",
        impact_statement: "No parseamos query strings de usuarios",
      },
      { vulnerability: "CVE-2024-29041", products: ["pkg:npm/express@4.0.0"], status: "not_affected" },
      { vulnerability: "CVE-2099-0001", products: ["pkg:npm/express"], status: "affected" },
    ],
  });

  it("lee OpenVEX y CycloneDX VEX", () => {
    expect(parseVex(OPENVEX, ".depscan-vex.json")).toHaveLength(3);
    const cdx = parseVex(
      JSON.stringify({
        bomFormat: "CycloneDX",
        components: [{ "bom-ref": "c1", purl: "pkg:npm/qs@6.7.0" }],
        vulnerabilities: [
          { id: "CVE-2022-24999", affects: [{ ref: "c1" }], analysis: { state: "false_positive" } },
        ],
      }),
      "x.vex.json",
    );
    expect(cdx).toEqual([
      {
        vulnerability: "CVE-2022-24999",
        aliases: [],
        products: ["pkg:npm/qs@6.7.0"],
        status: "not_affected",
        source: "x.vex.json",
      },
    ]);
  });

  it("empareja por ID o alias y por purl (sin versión = todas; con versión = exacta)", () => {
    const st = parseVex(OPENVEX, "v");
    const qs = { name: "qs", ecosystem: "npm", resolved: "6.7.0" } as Dependency;
    const express = { name: "express", ecosystem: "npm", resolved: "4.17.1" } as Dependency;
    expect(vexFor(qs, { id: "CVE-2022-24999", aliases: ["GHSA-hrpp-h998-j3pp"] }, st)?.status).toBe(
      "not_affected",
    );
    expect(vexFor(express, { id: "CVE-2024-29041", aliases: [] }, st)).toBeUndefined(); // la declaración es para 4.0.0
    expect(vexFor(express, { id: "CVE-2099-0001", aliases: [] }, st)).toBeUndefined(); // "affected" no suprime
  });

  it("el escaneo respeta .depscan-vex.json: la falla sale de los hallazgos y queda registrada", async () => {
    expect(isProjectFile(".depscan-vex.json")).toBe(true);
    expect(isManifestPath(".depscan-vex.json")).toBe(false);
    const r = await scan({ ".depscan-vex.json": OPENVEX });
    expect(r.findings.map((f) => f.dependency.name)).toEqual(["express"]);
    expect(r.summary.bySeverity.high).toBe(0);
    expect(r.suppressed).toEqual([
      {
        dependency: { name: "qs", ecosystem: "npm", version: "6.7.0" },
        id: "CVE-2022-24999",
        status: "not_affected",
        justification: "vulnerable_code_not_in_execute_path",
        impact: "No parseamos query strings de usuarios",
        source: ".depscan-vex.json",
      },
    ]);
    // El SBOM conserva la suprimida con su análisis.
    const bom = JSON.parse(renderCycloneDx(r, FIXED));
    expect(bom.vulnerabilities.find((v: { id: string }) => v.id === "CVE-2022-24999").analysis).toEqual({
      state: "not_affected",
      justification: "code_not_reachable",
      detail: "No parseamos query strings de usuarios. Declarado en .depscan-vex.json",
    });
  });

  it("un VEX mal formado se avisa y no se aplica", async () => {
    const r = await scan({ "x.openvex.json": "{no es json" });
    expect(r.warnings.join()).toContain("x.openvex.json: archivo VEX inválido");
    expect(r.findings).toHaveLength(2);
  });
});

describe("Fase 9: importar SBOM", () => {
  it("CycloneDX → dependencias con grafo; los tipos sin plugin se avisan", () => {
    const bom = {
      bomFormat: "CycloneDX",
      specVersion: "1.5",
      metadata: { component: { "bom-ref": "app" } },
      components: [
        { "bom-ref": "a", purl: "pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1" },
        { "bom-ref": "b", purl: "pkg:maven/org.apache.logging.log4j/log4j-api@2.14.1" },
        { "bom-ref": "t", purl: "pkg:pypi/pytest@7.0.0", scope: "optional" },
        { "bom-ref": "x", purl: "pkg:deb/debian/openssl@1.1.1" },
        { "bom-ref": "e", purl: "pkg:npm/left-pad@1.0.0", scope: "excluded" },
      ],
      dependencies: [
        { ref: "app", dependsOn: ["a", "t"] },
        { ref: "a", dependsOn: ["b"] },
      ],
    };
    const r = readSbom(JSON.stringify(bom), "bom.json");
    expect(
      r.dependencies.map(
        (d) =>
          `${d.ecosystem}:${d.name}@${d.resolved}${d.direct ? " directa" : ` ← ${d.requiredBy?.name}`}${d.dev ? " dev" : ""}`,
      ),
    ).toEqual([
      "Maven:org.apache.logging.log4j:log4j-core@2.14.1 directa",
      "Maven:org.apache.logging.log4j:log4j-api@2.14.1 ← org.apache.logging.log4j:log4j-core",
      "PyPI:pytest@7.0.0 directa dev",
    ]);
    expect(r.dependencies[0]!.resolution).toBe("sbom");
    expect(r.warnings).toEqual([
      'bom.json: 1 componente(s) de tipo purl "deb" sin ecosistema en DepScan; no se analizan',
    ]);
  });

  it("SPDX → dependencias (DEPENDS_ON y DEV_DEPENDENCY_OF)", () => {
    const ref = (purl: string) => [
      { referenceCategory: "PACKAGE-MANAGER", referenceType: "purl", referenceLocator: purl },
    ];
    const doc = {
      spdxVersion: "SPDX-2.3",
      packages: [
        { SPDXID: "SPDXRef-root", name: "app" },
        { SPDXID: "SPDXRef-1", name: "gin", externalRefs: ref("pkg:golang/github.com/gin-gonic/gin@v1.7.0") },
        {
          SPDXID: "SPDXRef-2",
          name: "testify",
          externalRefs: ref("pkg:golang/github.com/stretchr/testify@v1.8.0"),
        },
      ],
      relationships: [
        {
          spdxElementId: "SPDXRef-DOCUMENT",
          relationshipType: "DESCRIBES",
          relatedSpdxElement: "SPDXRef-root",
        },
        { spdxElementId: "SPDXRef-root", relationshipType: "DEPENDS_ON", relatedSpdxElement: "SPDXRef-1" },
        {
          spdxElementId: "SPDXRef-2",
          relationshipType: "DEV_DEPENDENCY_OF",
          relatedSpdxElement: "SPDXRef-root",
        },
      ],
    };
    const r = readSbom(JSON.stringify(doc), "app.spdx.json");
    expect(
      r.dependencies.map((d) => `${d.name}@${d.resolved}${d.direct ? " directa" : ""}${d.dev ? " dev" : ""}`),
    ).toEqual(["github.com/gin-gonic/gin@v1.7.0 directa", "github.com/stretchr/testify@v1.8.0 directa dev"]);
  });

  it("ida y vuelta: el CycloneDX de DepScan se vuelve a importar igual, sin repetir lo del lockfile", async () => {
    const report = await scan();
    const bom = renderCycloneDx(report, FIXED);
    expect(isManifestPath("out/depscan.cdx.json")).toBe(true);
    const alone = await resolveProject(files({ "depscan.cdx.json": bom }), {});
    const key = (d: Dependency) => `${d.ecosystem}|${d.name}|${d.resolved}|${d.direct}|${d.dev}`;
    expect(alone.dependencies.map(key).sort()).toEqual(report.dependencies.map(key).sort());
    const both = await resolveProject(files({ "package-lock.json": LOCK, "depscan.cdx.json": bom }), {});
    expect(both.dependencies).toHaveLength(report.dependencies.length);
    expect(both.manifests).toEqual(["package-lock.json"]); // el SBOM no aportó nada nuevo
  });
});
