import { describe, expect, it } from "vitest";
import {
  cycleOf,
  detectRuntimes,
  imageRuntime,
  readImages,
  unpinnedActionAlerts,
} from "../src/analysis/lifecycle.js";
import { isAffected } from "../src/analysis/affected.js";
import {
  actionVersion,
  boundOpenRanges,
  probeVersion,
  readActionRefs,
  refKind,
} from "../src/ecosystems/actions.js";
import { isManifestPath, isProjectFile } from "../src/project/files.js";
import { resolveProject } from "../src/resolver/resolve.js";
import { scanProject } from "../src/scan.js";
import type {
  LifecycleProduct,
  LifecycleSource,
  OsvVulnerability,
  PackageQuery,
  VulnSource,
} from "../src/sources/ports.js";

const files = (entries: Record<string, string>) => new Map(Object.entries(entries));
const NOW = Date.parse("2026-12-13T00:00:00Z");
const SHA = "11bd71901bbe5b1630ceea73d27597364c9af683";

const WORKFLOW = `name: ci
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@${SHA} # v4.0.2
      - uses: tj-actions/changed-files@v45
      - uses: "tj-actions/changed-files@v45" # repetida
      - uses: some/action@main
      - uses: github/codeql-action/init@v3.25.0
      - uses: ./.github/actions/local
      - uses: docker://alpine:3.18
      - name: sin uses
        run: echo hola
`;

describe("Fase 8: GitHub Actions", () => {
  it("cierra los rangos abiertos de líneas antiguas (GHSA-vqf5-2xx6-9wfm)", () => {
    const pkg = { ecosystem: "GitHub Actions", name: "github/codeql-action" };
    const bounded = boundOpenRanges([
      {
        package: pkg,
        ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "3.26.11" }, { fixed: "3.28.3" }] }],
      },
      { package: pkg, ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "2.26.11" }] }] },
    ]);
    expect(bounded[1]!.ranges![0]!.events).toEqual([{ introduced: "2.26.11" }, { fixed: "3.26.11" }]);
    expect(isAffected(probeVersion("3"), bounded, "GitHub Actions")).toBe(false); // v3 ya trae la corrección
    expect(isAffected("3.27.0", bounded, "GitHub Actions")).toBe(true);
    expect(isAffected(probeVersion("2"), bounded, "GitHub Actions")).toBe(true); // la línea 2 no se corrigió
  });

  it("lee los uses: de un workflow (sin locales ni docker://)", () => {
    expect(
      readActionRefs(WORKFLOW).map((r) => `${r.name}@${r.ref}${r.comment ? ` #${r.comment}` : ""}`),
    ).toEqual([
      "actions/checkout@v4",
      `actions/setup-node@${SHA} #v4.0.2`,
      "tj-actions/changed-files@v45",
      "tj-actions/changed-files@v45 #repetida", // el comentario solo cuenta como versión tras un SHA
      "some/action@main",
      "github/codeql-action@v3.25.0",
    ]);
  });

  it("versión comparable, tipo de referencia y sonda de etiquetas flotantes", () => {
    expect(actionVersion({ ref: "v4" })).toBe("4");
    expect(actionVersion({ ref: SHA, comment: "v4.0.2" })).toBe("4.0.2");
    expect(actionVersion({ ref: SHA })).toBeNull();
    expect(actionVersion({ ref: "main" })).toBeNull();
    expect([refKind(SHA), refKind("v4.1"), refKind("release/2024")]).toEqual(["sha", "tag", "branch"]);
    expect(probeVersion("45")).toBe("45.999999.999999");
    expect(probeVersion("4.1")).toBe("4.1.999999");
    expect(probeVersion("4.1.2")).toBe("4.1.2");
  });

  it("los workflows son manifiestos y se resuelven como dependencias directas", async () => {
    expect(isManifestPath(".github/workflows/ci.yml")).toBe(true);
    expect(isManifestPath("tools/action.yaml")).toBe(true);
    expect(isManifestPath("docs/ci.yml")).toBe(false);
    const r = await resolveProject(files({ ".github/workflows/ci.yml": WORKFLOW }), {});
    expect(r.manifests).toEqual([".github/workflows/ci.yml"]);
    expect(r.dependencies.map((d) => `${d.name}@${d.declared} → ${d.resolved} (${d.resolution})`)).toEqual([
      "actions/checkout@v4 → 4 (exact-pin)",
      `actions/setup-node@${SHA} → 4.0.2 (exact-pin)`,
      "tj-actions/changed-files@v45 → 45 (exact-pin)",
      "some/action@main → null (unknown)",
      "github/codeql-action@v3.25.0 → 3.25.0 (exact-pin)",
    ]);
  });

  it("alertas de acciones sin fijar: rama = aviso, etiqueta de terceros = info, las de GitHub y los SHA no", async () => {
    const r = await resolveProject(files({ ".github/workflows/ci.yml": WORKFLOW }), {});
    expect(
      unpinnedActionAlerts(r.dependencies).map(
        (a) => `${a.level}:${a.dependency!.name}@${a.message.includes("rama") ? "rama" : "etiqueta"}`,
      ),
    ).toEqual(["info:tj-actions/changed-files@etiqueta", "warning:some/action@rama"]);
  });

  it("los avisos se piden por paquete y los rangos se evalúan localmente (etiqueta flotante en su extremo superior)", async () => {
    const batch: PackageQuery[] = [];
    const perPackage: string[] = [];
    const advisory = (id: string, fixed: string): OsvVulnerability => ({
      id,
      summary: id,
      affected: [
        {
          package: { ecosystem: "GitHub Actions", name: "tj-actions/changed-files" },
          ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed }] }],
        },
      ],
    });
    const osv: VulnSource = {
      queryBatch: async (qs) => (batch.push(...qs), qs.map(() => [])),
      getVulnerability: async () => null,
      queryPackage: async (name) => {
        perPackage.push(name);
        return name === "tj-actions/changed-files"
          ? [advisory("GHSA-mrrh-fwg8-r2c3", "46.0.1"), advisory("GHSA-mcph-m25j-8j63", "41")]
          : [];
      },
    };
    const report = await scanProject(
      files({ ".github/workflows/ci.yml": WORKFLOW }),
      { osv },
      {
        target: { name: "ci", source: "upload" },
        remediation: false,
      },
    );
    expect(batch).toEqual([]); // nada de GitHub Actions va a la consulta por versión
    expect(perPackage.sort()).toEqual([
      "actions/checkout",
      "actions/setup-node",
      "github/codeql-action",
      "tj-actions/changed-files",
    ]);
    const f = report.findings.find((x) => x.dependency.name === "tj-actions/changed-files")!;
    // v45 (45.x) sigue afectada por el aviso corregido en 46.0.1, pero no por el de 41.
    expect(f.vulnerabilities.map((v) => v.id)).toEqual(["GHSA-mrrh-fwg8-r2c3"]);
    expect(report.alerts!.some((a) => a.kind === "unpinned-action")).toBe(true);
  });
});

const NODE: LifecycleProduct = {
  id: "nodejs",
  label: "Node.js",
  releases: [
    { name: "24", isEol: false, eolFrom: "2028-04-30" },
    { name: "16", isEol: true, eolFrom: "2023-09-11" },
  ],
};
const DEBIAN: LifecycleProduct = {
  id: "debian",
  label: "Debian",
  releases: [
    { name: "12", codename: "Bookworm", isEol: false, eolFrom: "2028-06-10" },
    { name: "10", codename: "Buster", isEol: true, eolFrom: "2022-09-10" },
  ],
};

describe("Fase 8: imágenes de contenedor (fin de soporte)", () => {
  it("lee FROM (sin etapas previas) e image: de compose", () => {
    const df = `ARG BASE=node:20
FROM --platform=linux/amd64 node:16-alpine AS build
RUN npm ci
FROM build AS test
FROM \${BASE}
FROM gcr.io/distroless/nodejs18-debian12
FROM python:3.8-slim-buster
FROM scratch
`;
    expect(readImages(df, "Dockerfile")).toEqual([
      "node:16-alpine",
      "${BASE}",
      "gcr.io/distroless/nodejs18-debian12",
      "python:3.8-slim-buster",
      "scratch",
    ]);
    expect(
      readImages(
        "services:\n  db:\n    image: postgres:11\n  web:\n    image: 'nginx:1.18'\n",
        "docker-compose.yml",
      ),
    ).toEqual(["postgres:11", "nginx:1.18"]);
  });

  it("imagen → producto o purl, versión o nombre en código", () => {
    expect(imageRuntime("node:16-alpine", "Dockerfile")).toMatchObject({
      purl: "pkg:docker/library/node",
      version: "16",
    });
    expect(imageRuntime("docker.io/library/python:3.8-slim", "Dockerfile")).toMatchObject({
      purl: "pkg:docker/library/python",
      version: "3.8",
    });
    expect(imageRuntime("debian:buster-slim", "Dockerfile")).toMatchObject({
      product: "debian",
      version: "buster",
      codename: true,
    });
    expect(imageRuntime("alpine:3.12", "Dockerfile")).toMatchObject({
      product: "alpine-linux",
      version: "3.12",
    });
    expect(imageRuntime("mcr.microsoft.com/dotnet/aspnet:6.0", "Dockerfile")).toMatchObject({
      product: "dotnet",
      version: "6.0",
    });
    expect(imageRuntime("bitnami/redis:6.2", "Dockerfile")).toMatchObject({
      purl: "pkg:docker/bitnami/redis",
    });
    for (const img of ["node", "node:latest", "node:lts-alpine", "gcr.io/x/y:1.0", "${BASE}", "scratch"])
      expect(imageRuntime(img, "Dockerfile"), img).toBeNull();
    expect(cycleOf("buster", DEBIAN.releases, true)?.name).toBe("10");
  });

  it("Dockerfile y compose se cargan como archivos de runtime", () => {
    for (const p of [
      "Dockerfile",
      "api/Dockerfile.prod",
      "web.Dockerfile",
      "Containerfile",
      "docker-compose.yml",
      "compose.yaml",
      "docker-compose.override.yml",
    ])
      expect(isProjectFile(p), p).toBe(true);
    expect(isManifestPath("Dockerfile")).toBe(false);
    expect(detectRuntimes(files({ Dockerfile: "FROM node:16\n" }))).toMatchObject([
      { version: "16", image: "node:16", exact: true },
    ]);
  });

  it("escaneo: alerta de imagen sin soporte resuelta por purl y por nombre en código", async () => {
    const osv: VulnSource = {
      queryBatch: async (qs) => qs.map(() => []),
      getVulnerability: async () => null,
    };
    const lifecycle: LifecycleSource = {
      productForPurl: async (p) => (p === "pkg:docker/library/node" ? "nodejs" : null),
      product: async (id) => (id === "nodejs" ? NODE : id === "debian" ? DEBIAN : null),
    };
    const r = await scanProject(
      files({
        "api/Dockerfile": "FROM node:16-alpine\n",
        "docker-compose.yml": "services:\n  x:\n    image: debian:buster\n",
      }),
      { osv, lifecycle },
      { target: { name: "infra", source: "upload" }, now: NOW },
    );
    expect(r.alerts!.map((a) => a.message).sort()).toEqual([
      "api/Dockerfile usa la imagen node:16-alpine (Node.js 16): sin soporte desde 2023-09-11; la versión con soporte más reciente es 24",
      "docker-compose.yml usa la imagen debian:buster (Debian 10): sin soporte desde 2022-09-10; la versión con soporte más reciente es 12",
    ]);
    expect(r.alerts!.every((a) => a.level === "high")).toBe(true);
  });
});
