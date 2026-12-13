import { describe, expect, it } from "vitest";
import {
  cycleOf,
  detectRuntimes,
  expressionClass,
  licenseClass,
  lifecycleAlert,
  metadataAlerts,
  purlWithoutVersion,
} from "../src/analysis/lifecycle.js";
import type { Dependency } from "../src/domain/types.js";
import { isManifestPath, isProjectFile } from "../src/project/files.js";
import { scanProject } from "../src/scan.js";
import { DepsDevClient } from "../src/sources/depsdev/depsdev-client.js";
import { EndOfLifeClient, normalizePurl } from "../src/sources/endoflife/endoflife-client.js";
import type {
  LifecycleProduct,
  LifecycleSource,
  PackageMetadataSource,
  VulnSource,
} from "../src/sources/ports.js";

const NOW = Date.parse("2026-12-13T00:00:00Z");
const files = (entries: Record<string, string>) => new Map(Object.entries(entries));
const dep = (over: Partial<Dependency>): Dependency =>
  ({
    name: "x",
    ecosystem: "npm",
    declared: null,
    resolved: "1.0.0",
    resolution: "lockfile",
    direct: true,
    dev: false,
    manifest: "package-lock.json",
    path: [],
    ...over,
  }) as Dependency;

const NODE: LifecycleProduct = {
  id: "nodejs",
  label: "Node.js",
  releases: [
    { name: "26", isEol: false, eolFrom: "2029-04-30" },
    { name: "24", isEol: false, eolFrom: "2028-04-30" },
    { name: "22", isEol: false, eolFrom: "2027-02-15" },
    { name: "20", isEol: true, eolFrom: "2026-04-30" },
    { name: "16", isEol: true, eolFrom: "2023-09-11" },
  ],
};
const EXPRESS: LifecycleProduct = {
  id: "express",
  label: "Express",
  releases: [
    { name: "5", isEol: false, eolFrom: null },
    { name: "4", isEol: false, eolFrom: "2027-01-31" },
    { name: "3", isEol: true, eolFrom: "2015-07-31" },
  ],
};

describe("Fase 7: ciclos de vida (endoflife.date)", () => {
  it("cycleOf toma el prefijo más largo por puntos", () => {
    const rel = [
      { name: "1.9", isEol: true, eolFrom: null },
      { name: "1.9.3", isEol: true, eolFrom: null },
      { name: "3.1", isEol: false, eolFrom: null },
      { name: "3", isEol: false, eolFrom: null },
    ];
    expect(cycleOf("1.9.3", rel)?.name).toBe("1.9.3");
    expect(cycleOf("1.9.2", rel)?.name).toBe("1.9");
    expect(cycleOf("v3.1.4", rel)?.name).toBe("3.1");
    expect(cycleOf("3.10.0", rel)?.name).toBe("3"); // "3.1" no es prefijo de "3.10"
    expect(cycleOf("2.0", rel)).toBeUndefined();
  });

  it("detecta los runtimes declarados en el proyecto", () => {
    const r = detectRuntimes(
      files({
        ".nvmrc": "v16.20.0\n",
        "package.json": JSON.stringify({ engines: { node: ">=14" } }),
        "api/pyproject.toml": '[project]\nname = "a"\nrequires-python = ">=3.7"\n',
        "poetry/pyproject.toml": '[tool.poetry.dependencies]\npython = "^3.8"\n',
        "go.mod": "module x\n\ngo 1.19\n",
        "tool/go.mod": "module y\n\ngo 1.21\ntoolchain go1.21.3\n",
        "App.csproj":
          "<Project><PropertyGroup><TargetFrameworks>net6.0;net8.0-android;net48</TargetFrameworks></PropertyGroup></Project>",
        "Old.csproj":
          "<Project><PropertyGroup><TargetFramework>netcoreapp3.1</TargetFramework></PropertyGroup></Project>",
        "global.json": JSON.stringify({ sdk: { version: "7.0.100" } }),
        ".tool-versions": "nodejs 18.17.0\npython 3.11.4 # comentario\nterraform 1.5.0\n",
        Gemfile: 'source "https://rubygems.org"\nruby "2.7.8"\n',
        "composer.json": JSON.stringify({ require: { php: "^7.4|^8.0" } }),
        "runtime.txt": "python-3.9.18\n",
      }),
    );
    const s = r.map((x) => `${x.product} ${x.version}${x.exact ? " fija" : ""} (${x.file})`).sort();
    expect(s).toEqual([
      "dotnet 3.1 fija (Old.csproj)",
      "dotnet 6.0 fija (App.csproj)",
      "dotnet 7.0.100 fija (global.json)",
      "dotnet 8.0 fija (App.csproj)",
      "go 1.19 (go.mod)",
      "go 1.21.3 fija (tool/go.mod)",
      "nodejs 14 (package.json)",
      "nodejs 16.20.0 fija (.nvmrc)",
      "nodejs 18.17.0 fija (.tool-versions)",
      "php 7.4 (composer.json)",
      "python 3.11.4 fija (.tool-versions)",
      "python 3.7 (api/pyproject.toml)",
      "python 3.8 (poetry/pyproject.toml)",
      "python 3.9.18 fija (runtime.txt)",
      "ruby 2.7.8 (Gemfile)",
    ]);
  });

  it("niveles: fijado y vencido = high; mínimo declarado = info; transitiva = warning; pronto = warning", () => {
    const fixed = { product: "nodejs", version: "16.20.0", file: ".nvmrc", exact: true };
    expect(lifecycleAlert({ product: NODE, version: "16.20.0", runtime: fixed }, NOW)).toMatchObject({
      kind: "eol",
      level: "high",
      product: { name: "Node.js", version: "16" },
      message:
        ".nvmrc fija Node.js 16: sin soporte desde 2023-09-11; la versión con soporte más reciente es 26",
      url: "https://endoflife.date/nodejs",
    });
    expect(
      lifecycleAlert(
        { product: NODE, version: "16", runtime: { ...fixed, file: "package.json", exact: false } },
        NOW,
      )?.level,
    ).toBe("info");
    // Vigente y lejos de su fin: sin alerta.
    expect(lifecycleAlert({ product: NODE, version: "24.1.0", runtime: fixed }, NOW)).toBeNull();
    // Termina en menos de 90 días.
    const soon = lifecycleAlert(
      { product: EXPRESS, version: "4.17.1", dependency: dep({ name: "express", resolved: "4.17.1" }) },
      NOW,
    )!;
    expect(soon.level).toBe("warning");
    expect(soon.message).toContain("su soporte termina el 2027-01-31 (en 49 días)");
    const old = dep({ name: "express", resolved: "3.21.2", direct: false });
    expect(lifecycleAlert({ product: EXPRESS, version: "3.21.2", dependency: old }, NOW)).toMatchObject({
      level: "warning",
      dependency: { name: "express", direct: false },
    });
    expect(
      lifecycleAlert({ product: EXPRESS, version: "3.21.2", dependency: { ...old, direct: true } }, NOW)
        ?.level,
    ).toBe("high");
  });

  it("purl sin versión de cada ecosistema y normalización de endoflife.date", () => {
    expect(purlWithoutVersion({ ecosystem: "npm", name: "@angular/core" })).toBe("pkg:npm/@angular/core");
    expect(purlWithoutVersion({ ecosystem: "Maven", name: "org.springframework:spring-core" })).toBe(
      "pkg:maven/org.springframework/spring-core",
    );
    expect(purlWithoutVersion({ ecosystem: "Packagist", name: "laravel/framework" })).toBe(
      "pkg:composer/laravel/framework",
    );
    expect(normalizePurl("pkg:npm/%40angular/core")).toBe(normalizePurl("pkg:npm/@Angular/core"));
  });

  it("EndOfLifeClient: índice purl → producto y ciclos", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      const body = url.endsWith("/identifiers/purl")
        ? { result: [{ identifier: "pkg:npm/%40angular/core", product: { name: "angular" } }] }
        : {
            result: {
              name: "angular",
              label: "Angular",
              releases: [{ name: "15", isEol: true, eolFrom: "2024-05-18", latest: { name: "15.2.10" } }],
            },
          };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const c = new EndOfLifeClient({ fetchImpl, baseUrl: "https://eol.test/api/v1" });
    expect(await c.productForPurl("pkg:npm/@angular/core")).toBe("angular");
    expect(await c.productForPurl("pkg:npm/react")).toBeNull();
    expect(await c.product("angular")).toEqual({
      id: "angular",
      label: "Angular",
      releases: [{ name: "15", isEol: true, eolFrom: "2024-05-18", latest: "15.2.10" }],
    });
    // El índice se descarga una sola vez.
    expect(calls.filter((u) => u.endsWith("/identifiers/purl"))).toHaveLength(1);
  });
});

describe("Fase 7: licencias y OpenSSF Scorecard (deps.dev)", () => {
  it("clasifica licencias y expresiones SPDX", () => {
    expect(licenseClass("MIT")).toBe("permissive");
    expect(licenseClass("GPL-3.0-only")).toBe("strong");
    expect(licenseClass("AGPL-3.0-or-later")).toBe("restricted");
    expect(licenseClass("LGPL-2.1-only")).toBe("weak");
    expect(expressionClass("MIT OR GPL-3.0-only")).toBe("permissive"); // se puede elegir MIT
    expect(expressionClass("LGPL-2.1-only AND MIT")).toBe("weak"); // se aplican las dos
    expect(expressionClass("(GPL-2.0-only WITH Classpath-exception-2.0) OR AGPL-3.0-only")).toBe("strong");
  });

  it("alertas de licencia, abandono y Scorecard bajo", () => {
    const d = dep({ name: "lib", resolved: "2.0.0" });
    expect(metadataAlerts(d, { licenses: ["MIT"] })).toEqual([]);
    const gpl = metadataAlerts(d, { licenses: ["GPL-3.0-only"] });
    expect(gpl).toMatchObject([{ kind: "license", level: "warning", source: "deps.dev" }]);
    expect(gpl[0]!.message).toContain("lib 2.0.0 usa GPL-3.0-only: licencia copyleft fuerte");
    expect(metadataAlerts(d, { licenses: ["SSPL-1.0"] })[0]?.level).toBe("high");
    const sc = (maintained: number, score: number) =>
      metadataAlerts(d, {
        licenses: [],
        scorecard: { repo: "github.com/a/lib", score, date: "2026-11-01", maintained },
      });
    expect(sc(0, 3)).toMatchObject([{ kind: "unmaintained", level: "warning" }]);
    expect(sc(5, 3)).toMatchObject([{ kind: "low-scorecard", level: "info" }]);
    expect(sc(10, 8)).toEqual([]);
  });

  it("DepsDevClient.metadata: licencias de la versión y Scorecard del repositorio de origen", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      const body = url.includes("/projects/")
        ? {
            scorecard: {
              date: "2026-08-24T00:00:00Z",
              overallScore: 8.5,
              checks: [{ name: "Maintained", score: 10 }],
            },
          }
        : {
            licenses: ["MIT"],
            relatedProjects: [
              { projectKey: { id: "github.com/expressjs/express" }, relationType: "ISSUE_TRACKER" },
              { projectKey: { id: "github.com/expressjs/express" }, relationType: "SOURCE_REPO" },
            ],
          };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const c = new DepsDevClient({ fetchImpl, baseUrl: "https://deps.test/v3" });
    expect(await c.metadata("npm", "express", "4.17.1")).toEqual({
      licenses: ["MIT"],
      scorecard: { repo: "github.com/expressjs/express", score: 8.5, date: "2026-08-24", maintained: 10 },
    });
    expect(urls).toEqual([
      "https://deps.test/v3/systems/npm/packages/express/versions/4.17.1",
      "https://deps.test/v3/projects/github.com%2Fexpressjs%2Fexpress",
    ]);
    expect(await c.metadata("Hex", "plug", "1.0.0")).toBeNull(); // deps.dev no cubre Hex
  });
});

describe("Fase 7: integración en scanProject", () => {
  const osv: VulnSource = { queryBatch: async (qs) => qs.map(() => []), getVulnerability: async () => null };
  const project = files({
    ".nvmrc": "16\n",
    "package.json": JSON.stringify({
      dependencies: { express: "^3.21.0", gpl: "1.0.0" },
      devDependencies: { tool: "1.0.0" },
    }),
    "package-lock.json": JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { express: "^3.21.0", gpl: "1.0.0" }, devDependencies: { tool: "1.0.0" } },
        "node_modules/express": { version: "3.21.2" },
        "node_modules/gpl": { version: "1.0.0" },
        "node_modules/tool": { version: "1.0.0", dev: true },
      },
    }),
  });
  const lifecycle: LifecycleSource = {
    productForPurl: async (purl) => (purl === "pkg:npm/express" ? "express" : null),
    product: async (id) => (id === "express" ? EXPRESS : id === "nodejs" ? NODE : null),
  };
  const asked: string[] = [];
  const metadata: PackageMetadataSource = {
    metadata: async (_e, name) => {
      asked.push(name);
      return { licenses: name === "gpl" ? ["GPL-2.0-only"] : ["MIT"] };
    },
  };
  const opts = { target: { name: "demo", source: "upload" as const }, now: NOW };

  it("los archivos de runtime se cargan pero no cuentan como manifiestos", () => {
    expect(isProjectFile("web/.nvmrc")).toBe(true);
    expect(isManifestPath("web/.nvmrc")).toBe(false);
    expect(isProjectFile("node_modules/x/.nvmrc")).toBe(false);
  });

  it("fin de soporte de frameworks y runtimes, y licencias solo de directas de producción", async () => {
    asked.length = 0;
    const r = await scanProject(project, { osv, lifecycle, metadata }, opts);
    expect(r.sourcesStatus).toMatchObject({ endOfLife: "ok", depsDev: "ok" });
    expect(r.manifests).not.toContain(".nvmrc");
    expect(asked.sort()).toEqual(["express", "gpl"]); // "tool" es de desarrollo
    expect(
      r.alerts!.map((a) => `${a.kind}:${a.level}:${a.dependency?.name ?? a.product?.name}`).sort(),
    ).toEqual(["eol:high:Node.js", "eol:high:express", "license:warning:gpl"]);
    // Las alertas no tocan la severidad de las vulnerabilidades.
    expect(r.summary.bySeverity).toEqual({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0 });
  });

  it("health: false no consulta nada; si endoflife.date falla, el escaneo sigue", async () => {
    asked.length = 0;
    const off = await scanProject(project, { osv, lifecycle, metadata }, { ...opts, health: false });
    expect(off.alerts).toEqual([]);
    expect(asked).toEqual([]);
    const broken: LifecycleSource = {
      productForPurl: async () => {
        throw new Error("HTTP 503");
      },
      product: async () => null,
    };
    const r = await scanProject(project, { osv, lifecycle: broken }, opts);
    expect(r.sourcesStatus?.endOfLife).toBe("unavailable");
    expect(r.warnings.join()).toContain("endoflife.date no respondió (HTTP 503)");
  });
});
