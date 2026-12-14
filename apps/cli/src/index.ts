#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { basename, relative, resolve, isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import {
  EpssClient,
  ExploitsClient,
  fetchGithubProject,
  DepsDevClient,
  EndOfLifeClient,
  isManifestPath,
  OssIndexClient,
  KevClient,
  MemoryCache,
  NvdClient,
  OsvClient,
  parseGithubRepo,
  readProjectDirectory,
  RegistryClient,
  renderCycloneDx,
  renderHtml,
  renderOpenVex,
  renderSarif,
  renderSpdx,
  renderText,
  scanProject,
  SCANNER_VERSION,
  shouldFail,
  type FailThreshold,
  type ProjectFiles,
  type ScanReport,
  type ScanTarget,
  VulnrichmentClient,
} from "@depscan/core";

/** Formatos de archivo (todos menos la tabla de la terminal). */
const RENDERERS: Record<string, (r: ScanReport) => string> = {
  json: (r) => JSON.stringify(r, null, 2),
  html: (r) => renderHtml(r),
  sarif: (r) => renderSarif(r),
  cyclonedx: (r) => renderCycloneDx(r),
  spdx: (r) => renderSpdx(r),
  openvex: (r) => renderOpenVex(r),
};

const HELP = `depscan ${SCANNER_VERSION} — escáner de dependencias vulnerables (npm, PyPI, Maven, NuGet, Flutter/Dart, Go, Rust, PHP, Ruby, Elixir, R, Julia, Swift, CocoaPods, Haskell, C/C++, GitHub Actions y Docker)

Uso:
  depscan [carpeta]                 Escanea una carpeta local (por defecto la actual)
  depscan --github owner/repo[@ref] Escanea un repositorio público de GitHub

Opciones:
  -f, --format <formato>            table (por defecto), json, html, sarif (GitHub Code Scanning),
                                    cyclonedx o spdx (SBOM) y openvex (plantilla VEX para editar)
  -o, --output <archivo>            Escribe el reporte en un archivo
      --fail-on <nivel>             critical | high | medium | low | none (por defecto: critical)
      --estimate                    Sin lockfile, estima versiones con el registro del ecosistema
      --nvd                         Enriquece con NVD (usa NVD_API_KEY si existe)
      --exploits                    Busca exploits públicos (Metasploit, Exploit-DB; descarga ~22 MB)
      --no-priority                 No consulta CISA KEV, EPSS ni Vulnrichment (sin red adicional)
      --no-depsdev                  No usa deps.dev (transitivas de Maven/Gradle sin lockfile, licencias, Scorecard)
      --no-health                   No revisa deprecados, versiones retiradas, fin de soporte, licencias ni Scorecard
      --exclude <rutas>             Carpetas a omitir, separadas por comas (p. ej. tests,examples)
      --no-dev                      Ignora devDependencies
      --no-remediation              No calcula versiones seguras ni mitigaciones (más rápido)
      --no-color                    Salida sin colores
  -h, --help                        Muestra esta ayuda

Códigos de salida: 0 sin hallazgos sobre el umbral · 1 hallazgos sobre el umbral · 2 error`;

const THRESHOLDS: FailThreshold[] = ["critical", "high", "medium", "low", "none"];

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      format: { type: "string", short: "f", default: "table" },
      output: { type: "string", short: "o" },
      "fail-on": { type: "string", default: "critical" },
      github: { type: "string" },
      estimate: { type: "boolean", default: false },
      nvd: { type: "boolean", default: false },
      exploits: { type: "boolean", default: false },
      "no-priority": { type: "boolean", default: false },
      "no-depsdev": { type: "boolean", default: false },
      "no-health": { type: "boolean", default: false },
      exclude: { type: "string" },
      "no-dev": { type: "boolean", default: false },
      "no-remediation": { type: "boolean", default: false },
      "no-color": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(HELP);
    return 0;
  }
  const format = values.format!;
  if (!(format in RENDERERS) && format !== "table") throw new Error(`Formato no válido: ${format}`);
  const failOn = values["fail-on"] as FailThreshold;
  if (!THRESHOLDS.includes(failOn)) throw new Error(`--fail-on no válido: ${failOn}`);

  const log = (msg: string) => process.stderr.write(`${msg}\n`);
  let files: ProjectFiles;
  let target: ScanTarget;
  if (values.github) {
    const ref = parseGithubRepo(values.github);
    if (!ref) throw new Error(`Repositorio no válido: ${values.github} (usa owner/repo o la URL de GitHub)`);
    log(`Descargando manifiestos de ${ref.owner}/${ref.repo}…`);
    const gh = await fetchGithubProject(ref, { token: process.env.GITHUB_TOKEN });
    files = gh.files;
    target = { name: `${ref.owner}/${ref.repo}`, source: "github", commit: gh.commit, ref: gh.ref };
  } else {
    const dir = resolve(positionals[0] ?? ".");
    files = await readProjectDirectory(dir);
    target = { name: basename(dir), source: "directory" };
  }
  // --exclude tests,benchmark: omite esas carpetas (relativas a la raíz escaneada).
  const excluded = (values.exclude ?? "")
    .split(",")
    .map((p) => p.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, ""))
    .filter(Boolean);
  if (excluded.length)
    for (const path of [...files.keys()])
      if (excluded.some((p) => path === p || path.startsWith(`${p}/`))) files.delete(path);
  log(`Manifiestos encontrados: ${[...files.keys()].filter(isManifestPath).length}`);

  const cache = new MemoryCache();
  const report = await scanProject(
    files,
    {
      osv: new OsvClient({ cache }),
      nvd: values.nvd ? new NvdClient({ apiKey: process.env.NVD_API_KEY, cache }) : undefined,
      registry: values.estimate || !values["no-remediation"] ? new RegistryClient({ cache }) : undefined,
      ...(values["no-priority"]
        ? {}
        : {
            vulnrichment: new VulnrichmentClient({ cache }),
            kev: new KevClient({ cache }),
            epss: new EpssClient({ cache }),
          }),
      ...(values.exploits ? { exploits: new ExploitsClient({ cache }) } : {}),
      ...(values["no-depsdev"] ? {} : depsDevSources(new DepsDevClient({ cache }))),
      ...(values["no-health"] ? {} : { lifecycle: new EndOfLifeClient({ cache }) }),
      // CocoaPods: OSS Index con las variables de entorno OSSINDEX_USER y OSSINDEX_TOKEN.
      ...(process.env.OSSINDEX_USER && process.env.OSSINDEX_TOKEN
        ? {
            ossIndex: new OssIndexClient({
              user: process.env.OSSINDEX_USER,
              token: process.env.OSSINDEX_TOKEN,
              cache,
            }),
          }
        : {}),
    },
    {
      target,
      estimate: values.estimate,
      enrichNvd: values.nvd,
      includeDev: !values["no-dev"],
      remediation: !values["no-remediation"],
      health: !values["no-health"],
      onProgress: (stage) => log(`· ${stage}`),
    },
  );

  const color = !values["no-color"] && !values.output && process.stdout.isTTY;
  const out = format === "table" ? renderText(report, color) : RENDERERS[format]!(report);
  if (values.output) {
    // El reporte solo se escribe dentro de la carpeta actual (evita path traversal: ../../etc/x).
    const destino = resolve(process.cwd(), values.output);
    const rel = relative(process.cwd(), destino);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
      throw new Error(`--output debe estar dentro de la carpeta actual: ${values.output}`);
    }
    await writeFile(destino, out, "utf8");
    log(`Reporte escrito en ${rel}`);
    if (format !== "table") log(renderText(report, false).split("\n").slice(0, 4).join("\n"));
  } else {
    console.log(out);
  }
  return shouldFail(report.summary, failOn) ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  },
);

/** Un mismo cliente de deps.dev sirve como grafo de transitivas y como fuente de metadatos. */
function depsDevSources(client: DepsDevClient): { graph: DepsDevClient; metadata: DepsDevClient } {
  return { graph: client, metadata: client };
}
