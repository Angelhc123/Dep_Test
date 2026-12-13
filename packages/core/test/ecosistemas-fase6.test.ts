import { describe, expect, it } from "vitest";
import type { Dependency } from "../src/domain/types.js";
import { ecosystemPlugins } from "../src/ecosystems/index.js";
import { isManifestPath } from "../src/project/files.js";
import { resolveProject } from "../src/resolver/resolve.js";
import { scanProject } from "../src/scan.js";
import { OssIndexClient, purlOf } from "../src/sources/ossindex/ossindex-client.js";
import type { PackageQuery, VulnSource } from "../src/sources/ports.js";
import { satisfies } from "../src/versions/index.js";

const files = (entries: Record<string, string>) => new Map(Object.entries(entries));
const shape = (deps: Dependency[]) =>
  deps
    .map((d) => `${d.ecosystem}:${d.name}@${d.resolved}${d.direct ? " directa" : ""}${d.dev ? " dev" : ""}`)
    .sort();

const PACKAGE_SWIFT = `// swift-tools-version:5.7
import PackageDescription
let package = Package(
  name: "Demo",
  dependencies: [
    .package(url: "https://github.com/apple/swift-nio.git", from: "2.29.0"),
    .package(url: "https://github.com/Alamofire/Alamofire.git", exact: "5.4.0"),
    .package(url: "git@github.com:pointfreeco/swift-composable-architecture.git", branch: "main"),
    .package(path: "../Local"),
  ]
)`;

const PACKAGE_RESOLVED_V2 = JSON.stringify({
  pins: [
    {
      identity: "swift-nio",
      kind: "remoteSourceControl",
      location: "https://github.com/apple/swift-nio.git",
      state: { revision: "a", version: "2.29.0" },
    },
    {
      identity: "alamofire",
      kind: "remoteSourceControl",
      location: "https://github.com/Alamofire/Alamofire.git",
      state: { revision: "b", version: "5.4.0" },
    },
    {
      identity: "swift-log",
      kind: "remoteSourceControl",
      location: "https://github.com/apple/swift-log",
      state: { revision: "c", version: "1.4.2" },
    },
    {
      identity: "swift-composable-architecture",
      location: "https://github.com/pointfreeco/swift-composable-architecture",
      state: { branch: "main", revision: "d" },
    },
  ],
  version: 2,
});

const PODFILE_LOCK = `PODS:
  - Alamofire (4.9.1)
  - Firebase/Core (8.0.0):
    - Firebase/CoreOnly
    - FirebaseAnalytics (= 8.0.0)
  - Firebase/CoreOnly (8.0.0):
    - FirebaseCore (= 8.0.0)
  - FirebaseAnalytics (8.0.0)
  - FirebaseCore (8.0.0)
  - MiPodLocal (1.0.0)

DEPENDENCIES:
  - Alamofire (~> 4.9)
  - Firebase/Core
  - MiPodLocal (from \`../MiPodLocal\`)

SPEC REPOS:
  trunk:
    - Alamofire
    - Firebase

EXTERNAL SOURCES:
  MiPodLocal:
    :path: "../MiPodLocal"

PODFILE CHECKSUM: abc

COCOAPODS: 1.11.3
`;

describe("Fase 6: iOS (Swift Package Manager y CocoaPods)", () => {
  it("Package.swift + Package.resolved (v2): URL normalizada, ramas omitidas con aviso", async () => {
    const r = await resolveProject(
      files({ "Package.swift": PACKAGE_SWIFT, "Package.resolved": PACKAGE_RESOLVED_V2 }),
      {},
    );
    expect(shape(r.dependencies)).toEqual([
      "SwiftURL:github.com/Alamofire/Alamofire@5.4.0 directa",
      "SwiftURL:github.com/apple/swift-log@1.4.2",
      "SwiftURL:github.com/apple/swift-nio@2.29.0 directa",
    ]);
    expect(r.warnings.join()).toContain("rama o commit");
  });

  it("Package.resolved v1 dentro de un proyecto de Xcode (sin Package.swift: todas directas)", async () => {
    const v1 = JSON.stringify({
      object: {
        pins: [
          {
            package: "swift-nio",
            repositoryURL: "https://github.com/apple/swift-nio.git",
            state: { version: "2.40.0" },
          },
        ],
      },
      version: 1,
    });
    const path = "App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved";
    expect(isManifestPath(path)).toBe(true);
    const r = await resolveProject(files({ [path]: v1 }), {});
    expect(shape(r.dependencies)).toEqual(["SwiftURL:github.com/apple/swift-nio@2.40.0 directa"]);
  });

  it("Podfile.lock: subespecificaciones al pod raíz, grafo y pods locales omitidos", async () => {
    const r = await resolveProject(files({ "ios/Podfile.lock": PODFILE_LOCK }), {});
    expect(shape(r.dependencies)).toEqual([
      "CocoaPods:Alamofire@4.9.1 directa",
      "CocoaPods:Firebase@8.0.0 directa",
      "CocoaPods:FirebaseAnalytics@8.0.0",
      "CocoaPods:FirebaseCore@8.0.0",
    ]);
    expect(r.dependencies.find((d) => d.name === "FirebaseCore")).toMatchObject({
      path: ["Firebase", "FirebaseCore"],
      requiredBy: { name: "Firebase", range: "= 8.0.0" },
    });
  });
});

describe("Fase 6: CocoaPods solo se consulta en OSS Index (regla 2 del plan)", () => {
  const osvCalls: PackageQuery[][] = [];
  const osv: VulnSource = {
    queryBatch: async (qs) => (osvCalls.push(qs), qs.map(() => [])),
    getVulnerability: async () => null,
  };
  const project = files({
    "Podfile.lock": PODFILE_LOCK,
    "package-lock.json": JSON.stringify({
      lockfileVersion: 3,
      packages: { "": {}, "node_modules/x": { version: "1.0.0" } },
    }),
  });

  it("solo CocoaPods declara OSS Index como fuente de descubrimiento", () => {
    expect(
      ecosystemPlugins()
        .filter((p) => p.discovery === "ossindex")
        .map((p) => p.id),
    ).toEqual(["CocoaPods"]);
  });

  it("sin credenciales: OSV no recibe los pods y el reporte avisa", async () => {
    osvCalls.length = 0;
    const report = await scanProject(
      project,
      { osv },
      { target: { name: "ios", source: "upload" }, health: false },
    );
    expect(osvCalls.flat().map((q) => q.ecosystem)).toEqual(["npm"]);
    expect(report.sourcesStatus.ossIndex).toBe("disabled");
    expect(report.warnings.join()).toContain("OSSINDEX_USER");
  });

  it("con OSS Index: los avisos se traducen al formato de OSV y entran al reporte", async () => {
    osvCalls.length = 0;
    const seen: unknown[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { coordinates: string[] };
      seen.push({ auth: (init.headers as Record<string, string>).Authorization, coords: body.coordinates });
      const coord = body.coordinates[0]!;
      const vulns = coord.includes("Alamofire")
        ? [
            {
              id: "abc",
              displayName: "CVE-2021-0001",
              cve: "CVE-2021-0001",
              title: "Falla de prueba en Alamofire",
              cvssVector: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H",
              cwe: "CWE-295",
              reference: "https://ossindex.sonatype.org/vulnerability/abc",
            },
          ]
        : [];
      return new Response(JSON.stringify([{ coordinates: coord, vulnerabilities: vulns }]), { status: 200 });
    }) as unknown as typeof fetch;
    const ossIndex = new OssIndexClient({ user: "u", token: "t", fetchImpl });
    const report = await scanProject(
      project,
      { osv, ossIndex },
      { target: { name: "ios", source: "upload" }, health: false },
    );
    expect(osvCalls.flat().map((q) => q.ecosystem)).toEqual(["npm"]);
    expect(seen[0]).toMatchObject({
      auth: `Basic ${btoa("u:t")}`,
      coords: ["pkg:cocoapods/Alamofire@4.9.1"],
    });
    expect(report.sourcesStatus.ossIndex).toBe("ok");
    const f = report.findings.find((x) => x.dependency.name === "Alamofire")!;
    expect(f.maxSeverity).toBe("critical");
    expect(f.vulnerabilities[0]).toMatchObject({ id: "CVE-2021-0001", cwes: ["CWE-295"] });
  });

  it("si OSS Index falla, el escaneo sigue y lo marca no disponible", async () => {
    const failing: VulnSource = {
      queryBatch: async () => {
        throw new Error("HTTP 401");
      },
      getVulnerability: async () => null,
    };
    const report = await scanProject(
      project,
      { osv, ossIndex: failing },
      { target: { name: "ios", source: "upload" }, health: false },
    );
    expect(report.sourcesStatus.ossIndex).toBe("unavailable");
    expect(report.warnings.join()).toContain("OSS Index no respondió");
  });

  it("purl de CocoaPods", () => {
    expect(purlOf({ ecosystem: "CocoaPods", name: "Alamofire", version: "4.9.1" })).toBe(
      "pkg:cocoapods/Alamofire@4.9.1",
    );
  });
});

describe("Fase 6: Haskell, Conan y Bioconductor", () => {
  it("PVP de Haskell: ^>= y &&", () => {
    expect(satisfies("Hackage", "1.5.6.0", "^>=1.5.2")).toBe(true);
    expect(satisfies("Hackage", "1.6.0.0", "^>=1.5.2")).toBe(false);
    expect(satisfies("Hackage", "4.14.1.0", ">=4.14 && <5")).toBe(true);
    expect(satisfies("Hackage", "2.0", ">=1.0 && <2 || ==3.0")).toBe(false);
  });

  it("*.cabal + cabal.project.freeze (test-suite = dev, base omitido)", async () => {
    const r = await resolveProject(
      files({
        "demo.cabal": `cabal-version: 2.4
name: demo
version: 0.1.0

library
  build-depends:
      base >=4.14 && <5
    , aeson ^>=1.5
    , text

test-suite spec
  type: exitcode-stdio-1.0
  build-depends: base, hspec >=2.7
`,
        "cabal.project.freeze": `active-repositories: hackage.haskell.org:merge
constraints: any.aeson ==1.5.6.0,
             aeson -cffi +ordered-keymap,
             any.base ==4.14.1.0,
             any.hspec ==2.7.10,
             any.text ==1.2.4.1
index-state: hackage.haskell.org 2021-06-01T00:00:00Z
`,
      }),
      {},
    );
    expect(shape(r.dependencies)).toEqual([
      "Hackage:aeson@1.5.6.0 directa",
      "Hackage:hspec@2.7.10 directa dev",
      "Hackage:text@1.2.4.1 directa",
    ]);
  });

  it("stack.yaml.lock (extra-deps) avisa que el snapshot no se analiza", async () => {
    const r = await resolveProject(
      files({
        "stack.yaml.lock": `packages:
- completed:
    hackage: aeson-1.5.6.0@sha256:abc,1234
    pantry-tree:
      sha256: def
      size: 100
  original:
    hackage: aeson-1.5.6.0
snapshots:
- completed:
    sha256: x
    url: https://raw.githubusercontent.com/commercialhaskell/stackage-snapshots/master/lts/18/0.yaml
  original: lts-18.0
`,
      }),
      {},
    );
    expect(shape(r.dependencies)).toEqual(["Hackage:aeson@1.5.6.0 directa"]);
    expect(r.warnings.join()).toContain("snapshot de Stackage");
  });

  it("Conan: conanfile.txt + conan.lock (formato 2) y conanfile.py sin lockfile", async () => {
    const r = await resolveProject(
      files({
        "cpp/conanfile.txt":
          "[requires]\nopenssl/1.1.1k\nzlib/1.2.11 # comentario\n\n[tool_requires]\ncmake/3.22.0\n\n[generators]\nCMakeDeps\n",
        "cpp/conan.lock": JSON.stringify({
          version: "0.5",
          requires: ["openssl/1.1.1k#rev1%1690000000.0", "zlib/1.2.11#rev2%1690000000.0"],
          build_requires: ["cmake/3.22.0#rev3%1690000000.0"],
        }),
        "py/conanfile.py": `from conan import ConanFile\nclass Demo(ConanFile):\n    requires = ("boost/1.80.0", "fmt/[>=9.0 <10]")\n    def build_requirements(self):\n        self.tool_requires("ninja/1.11.1")\n`,
      }),
      {},
    );
    expect(shape(r.dependencies)).toEqual([
      "ConanCenter:boost@1.80.0 directa",
      "ConanCenter:cmake@3.22.0 directa dev",
      "ConanCenter:fmt@null directa",
      "ConanCenter:ninja@1.11.1 directa dev",
      "ConanCenter:openssl@1.1.1k directa",
      "ConanCenter:zlib@1.2.11 directa",
    ]);
    expect(r.dependencies.find((d) => d.name === "fmt")?.declared).toBe(">=9.0 <10");
  });

  it("renv.lock alimenta CRAN y Bioconductor sin repetir el archivo en los manifiestos", async () => {
    const r = await resolveProject(
      files({
        "renv.lock": JSON.stringify({
          Packages: {
            dplyr: { Package: "dplyr", Version: "1.0.0", Source: "Repository", Repository: "CRAN" },
            Biobase: {
              Package: "Biobase",
              Version: "2.60.0",
              Source: "Bioconductor",
              Requirements: ["BiocGenerics"],
            },
            BiocGenerics: { Package: "BiocGenerics", Version: "0.46.0", Source: "Bioconductor" },
          },
        }),
      }),
      {},
    );
    expect(shape(r.dependencies)).toEqual([
      "Bioconductor:Biobase@2.60.0 directa",
      "Bioconductor:BiocGenerics@0.46.0",
      "CRAN:dplyr@1.0.0 directa",
    ]);
    expect(r.manifests).toEqual(["renv.lock"]);
  });
});
