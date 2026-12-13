import type { Dependency, HealthAlert, ProjectFiles } from "../domain/types.js";
import { ecosystemPlugin } from "../ecosystems/index.js";
import { parseToml, tomlString, tomlTable } from "../parsers/formats/toml.js";
import type { LifecycleProduct, LifecycleRelease, PackageMetadata } from "../sources/ports.js";

/**
 * Fase 7 (salud y cumplimiento): fin de soporte de runtimes y frameworks (endoflife.date),
 * licencias y OpenSSF Scorecard (deps.dev). Todo va a `report.alerts`: nada de esto cambia
 * la severidad de las vulnerabilidades (regla 5 del plan: las alertas van aparte).
 */

// ---------- Runtimes declarados por el proyecto ----------

/** Archivos que solo declaran la versión del runtime (no son manifiestos de dependencias). */
const RUNTIME_FILES = new Set([
  ".nvmrc",
  ".node-version",
  ".python-version",
  "runtime.txt",
  ".ruby-version",
  "global.json",
  ".tool-versions",
]);

/** Dockerfile, Containerfile, api.Dockerfile, Dockerfile.prod, docker-compose.yml, compose.yaml… */
const CONTAINER_FILE =
  /^(Dockerfile|Containerfile)(\..+)?$|\.(Dockerfile|Containerfile)$|^(docker-)?compose(\.[\w-]+)?\.ya?ml$/i;

export function isRuntimeFile(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return RUNTIME_FILES.has(base) || CONTAINER_FILE.test(base);
}

/** Runtime declarado: `exact` si el archivo dice cuál se usa; si no, es el mínimo compatible. */
export interface RuntimeUse {
  /** Producto de endoflife.date; si falta, se busca por `purl` (imágenes de contenedor). */
  product?: string;
  purl?: string;
  /** Versión, o nombre en código si `codename` (debian:bookworm, ubuntu:jammy). */
  version: string;
  codename?: boolean;
  file: string;
  exact: boolean;
  /** Imagen de contenedor tal como aparece ("node:16-alpine"). */
  image?: string;
}

/**
 * Imágenes oficiales que endoflife.date no lista por purl (comprobado el 2026-12-13); el resto
 * se busca por `pkg:docker/library/<imagen>`.
 */
const IMAGE_PRODUCTS: Record<string, string> = {
  ubuntu: "ubuntu",
  debian: "debian",
  alpine: "alpine-linux",
  nginx: "nginx",
  php: "php",
  "eclipse-temurin": "eclipse-temurin",
  mongo: "mongodb",
  centos: "centos",
  fedora: "fedora",
  rabbitmq: "rabbitmq",
  elasticsearch: "elasticsearch",
  tomcat: "tomcat",
  httpd: "apache-http-server",
  "mcr.microsoft.com/dotnet/sdk": "dotnet",
  "mcr.microsoft.com/dotnet/aspnet": "dotnet",
  "mcr.microsoft.com/dotnet/runtime": "dotnet",
};

/** "node:16-alpine" → producto/purl y versión; null si no se puede saber (latest, variables, digest solo). */
export function imageRuntime(image: string, file: string): RuntimeUse | null {
  if (image.includes("$") || image === "scratch") return null;
  const at = image.indexOf("@");
  const ref = at === -1 ? image : image.slice(0, at);
  const colon = ref.lastIndexOf(":");
  const slash = ref.lastIndexOf("/");
  if (colon === -1 || colon < slash) return null; // sin etiqueta = latest
  let name = ref.slice(0, colon).toLowerCase();
  const tag = ref.slice(colon + 1);
  name = name
    .replace(/^(docker\.io|index\.docker\.io|registry-1\.docker\.io)\//, "")
    .replace(/^library\//, "");
  const product = IMAGE_PRODUCTS[name];
  const official = !name.includes("/");
  if (!product && !official && name.split("/")[0]!.includes(".")) return null; // otro registro
  const version = /^v?(\d+(?:\.\d+)*)/.exec(tag)?.[1];
  const codename = !version ? /^([a-z]+)(?:-|$)/.exec(tag)?.[1] : undefined;
  if (
    !version &&
    (!codename || ["latest", "lts", "stable", "current", "edge", "slim", "alpine"].includes(codename))
  )
    return null;
  return {
    ...(product ? { product } : { purl: `pkg:docker/${official ? "library/" : ""}${name}` }),
    version: version ?? codename!,
    ...(version ? {} : { codename: true }),
    file,
    exact: true,
    image,
  };
}

/** Imágenes de `FROM` (sin las etapas previas del mismo Dockerfile) y de `image:` en compose. */
export function readImages(text: string, path: string): string[] {
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (/compose/i.test(base) && /\.ya?ml$/i.test(base))
    return [...text.matchAll(/^\s*image:\s*["']?([^"'\s#]+)/gm)].map((m) => m[1]!);
  const stages = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(/^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/gim)) {
    if (!stages.has(m[1]!.toLowerCase())) out.push(m[1]!);
    if (m[2]) stages.add(m[2].toLowerCase());
  }
  return out;
}

/** Primer número de versión de un texto o rango: ">=3.8,<4" → "3.8"; "v18.17.0" → "18.17.0". */
export function firstVersion(text: string): string | null {
  return /(\d+(?:\.\d+)*)/.exec(text)?.[1] ?? null;
}

const ASDF: Record<string, string> = {
  nodejs: "nodejs",
  node: "nodejs",
  python: "python",
  ruby: "ruby",
  golang: "go",
  go: "go",
  php: "php",
  dotnet: "dotnet",
  "dotnet-core": "dotnet",
  kotlin: "kotlin",
};

export function detectRuntimes(files: ProjectFiles): RuntimeUse[] {
  const out: RuntimeUse[] = [];
  const add = (product: string, raw: string | undefined | null, file: string, exact: boolean) => {
    const version = raw ? firstVersion(raw) : null;
    if (version) out.push({ product, version, file, exact });
  };
  for (const [path, text] of files) {
    const base = path.slice(path.lastIndexOf("/") + 1);
    try {
      switch (base) {
        case ".nvmrc":
        case ".node-version":
          add("nodejs", text.trim().split(/\s/)[0], path, true);
          break;
        case ".python-version":
          add("python", text.trim().split(/\s/)[0], path, true);
          break;
        case "runtime.txt":
          if (/^python-/.test(text.trim())) add("python", text.trim(), path, true);
          break;
        case ".ruby-version":
          add("ruby", text.trim().split(/\s/)[0], path, true);
          break;
        case "global.json":
          add("dotnet", (JSON.parse(text) as { sdk?: { version?: string } }).sdk?.version, path, true);
          break;
        case ".tool-versions":
          for (const line of text.split(/\r?\n/)) {
            const [tool, version] = line.replace(/#.*$/, "").trim().split(/\s+/);
            if (tool && ASDF[tool]) add(ASDF[tool], version, path, true);
          }
          break;
        case "package.json":
          add("nodejs", (JSON.parse(text) as { engines?: { node?: string } }).engines?.node, path, false);
          break;
        case "composer.json":
          add("php", (JSON.parse(text) as { require?: Record<string, string> }).require?.php, path, false);
          break;
        case "pyproject.toml": {
          const doc = parseToml(text);
          const poetry = tomlTable(tomlTable(tomlTable(doc.tool).poetry).dependencies).python;
          add(
            "python",
            tomlString(tomlTable(doc.project)["requires-python"]) ?? tomlString(poetry),
            path,
            false,
          );
          break;
        }
        case "go.mod": {
          const toolchain = /^toolchain\s+go(\S+)/m.exec(text)?.[1];
          if (toolchain) add("go", toolchain, path, true);
          else add("go", /^go\s+(\S+)/m.exec(text)?.[1], path, false);
          break;
        }
        case "Gemfile":
          add("ruby", /^\s*ruby\s+["']([^"']+)["']/m.exec(text)?.[1], path, false);
          break;
        default:
          if (CONTAINER_FILE.test(base)) {
            for (const image of readImages(text, path)) {
              const r = imageRuntime(image, path);
              if (r) out.push(r);
            }
          } else if (/\.(cs|fs|vb)proj$/.test(base)) {
            // net8.0, net6.0-android, netcoreapp3.1 (net4x y netstandard son otros productos).
            const tfms = /<TargetFrameworks?>([^<]+)</.exec(text)?.[1] ?? "";
            for (const tfm of tfms.split(";")) {
              const m = /^(?:net(\d{1,2}\.\d)|netcoreapp(\d\.\d))/.exec(tfm.trim());
              const v = m?.[1] ?? m?.[2];
              if (v && Number(v.split(".")[0]) >= (m?.[1] ? 5 : 1)) add("dotnet", v, path, true);
            }
          }
      }
    } catch {
      // Un archivo mal formado ya lo reporta el parser de su ecosistema.
    }
  }
  return out;
}

// ---------- Ciclos de vida ----------

/** Ciclo al que pertenece una versión: el de nombre más largo que sea prefijo por puntos. */
export function cycleOf(
  version: string,
  releases: LifecycleRelease[],
  codename = false,
): LifecycleRelease | undefined {
  if (codename) {
    const c = version.toLowerCase();
    return releases.find((r) => r.codename?.split(/\s/)[0]?.toLowerCase() === c);
  }
  const v = version.replace(/^v/i, "");
  let best: LifecycleRelease | undefined;
  for (const r of releases) {
    if ((v === r.name || v.startsWith(`${r.name}.`)) && r.name.length > (best?.name.length ?? -1)) best = r;
  }
  return best;
}

/** Días que faltan para una fecha ISO (negativo si ya pasó). */
const daysUntil = (iso: string, now: number) => Math.floor((Date.parse(iso) - now) / 86_400_000);

/** Ciclo vigente más nuevo, para sugerir a cuál pasar. */
const newestSupported = (p: LifecycleProduct) => p.releases.find((r) => !r.isEol);

export interface LifecycleSubject {
  product: LifecycleProduct;
  version: string;
  /** Dependencia que lo trae (frameworks), si la hay. */
  dependency?: Dependency;
  /** Runtime declarado en un archivo del proyecto. */
  runtime?: RuntimeUse;
}

/**
 * Alerta de fin de soporte: "high" si ya terminó y el proyecto lo usa directamente (o lo fija
 * su archivo de runtime); "warning" si lo trae una transitiva o si termina en menos de 90 días;
 * "info" si solo se declara compatibilidad mínima con una versión sin soporte.
 */
export function lifecycleAlert(s: LifecycleSubject, now = Date.now()): HealthAlert | null {
  const cycle = cycleOf(s.version, s.product.releases, s.runtime?.codename);
  if (!cycle) return null;
  const days = cycle.eolFrom ? daysUntil(cycle.eolFrom, now) : null;
  const ended = cycle.isEol || (days !== null && days < 0);
  const soon = !ended && days !== null && days <= 90;
  if (!ended && !soon) return null;
  const label = `${s.product.label} ${cycle.name}`;
  const next = newestSupported(s.product);
  const advice =
    next && next.name !== cycle.name ? `; la versión con soporte más reciente es ${next.name}` : "";
  const when = ended
    ? cycle.eolFrom
      ? `sin soporte desde ${cycle.eolFrom}`
      : "sin soporte"
    : `su soporte termina el ${cycle.eolFrom} (en ${days} días)`;
  let level: HealthAlert["level"];
  let message: string;
  if (s.runtime) {
    level = !ended ? "warning" : s.runtime.exact ? "high" : "info";
    message = s.runtime.image
      ? `${s.runtime.file} usa la imagen ${s.runtime.image} (${label}): ${when}${advice}`
      : s.runtime.exact
        ? `${s.runtime.file} fija ${label}: ${when}${advice}`
        : `${s.runtime.file} todavía declara compatibilidad con ${label}, ${when}${advice}`;
  } else {
    const dep = s.dependency!;
    level = !ended ? "warning" : dep.direct ? "high" : "warning";
    message = `${dep.name} ${dep.resolved} es ${label}: ${when}${advice}`;
  }
  return {
    kind: "eol",
    level,
    product: { name: s.product.label, version: cycle.name },
    ...(s.dependency
      ? {
          dependency: {
            name: s.dependency.name,
            ecosystem: s.dependency.ecosystem,
            version: s.dependency.resolved,
            direct: s.dependency.direct,
          },
        }
      : {}),
    message,
    source: "endoflife.date",
    url: `https://endoflife.date/${s.product.id}`,
  };
}

/** Package URL sin versión de una dependencia ("pkg:maven/org.springframework/spring-core"). */
export function purlWithoutVersion(dep: Pick<Dependency, "ecosystem" | "name">): string {
  const type = ecosystemPlugin(dep.ecosystem).purlType;
  const name = dep.ecosystem === "Maven" ? dep.name.replace(":", "/") : dep.name;
  return `pkg:${type}/${name}`;
}

// ---------- Licencias y Scorecard ----------

type LicenseClass = "permissive" | "weak" | "strong" | "restricted";

/** Clase de una licencia SPDX (sin expresiones). */
export function licenseClass(id: string): LicenseClass {
  const l = id.trim().toUpperCase();
  if (/^(AGPL|SSPL|BUSL|CC-BY(-SA)?-NC|POLYFORM-NONCOMMERCIAL|COMMONS-CLAUSE|EUPL)/.test(l))
    return "restricted";
  if (/^(GPL|OSL|CC-BY-SA|QPL|SLEEPYCAT|RPL)/.test(l)) return "strong";
  if (/^(LGPL|MPL|EPL|CDDL|CPL|MS-RL|CECILL|APSL|ODBL)/.test(l)) return "weak";
  return "permissive";
}

/**
 * Clase efectiva de una expresión SPDX: con "OR" se puede elegir la más permisiva; con "AND"
 * se aplican todas (manda la más restrictiva).
 */
const ORDER: LicenseClass[] = ["permissive", "weak", "strong", "restricted"];
const rank = (c: LicenseClass) => ORDER.indexOf(c);

export function expressionClass(expr: string): LicenseClass {
  const alternatives = expr.replace(/[()]/g, " ").split(/\s+OR\s+/i);
  return alternatives
    .map((alt) =>
      alt
        .split(/\s+AND\s+/i)
        .map((id) => licenseClass(id.replace(/\s+WITH\s+.*$/i, "")))
        .reduce((a, b) => (rank(b) > rank(a) ? b : a), "permissive" as LicenseClass),
    )
    .reduce((a, b) => (rank(b) < rank(a) ? b : a));
}

const LICENSE_TEXT: Record<Exclude<LicenseClass, "permissive">, string> = {
  restricted:
    "licencia con restricciones de uso en red o comercial: revisa si es compatible con cómo distribuyes u ofreces tu software",
  strong:
    "licencia copyleft fuerte: si distribuyes tu software, puede obligarte a publicar su código con la misma licencia",
  weak: "licencia copyleft débil: los cambios a esta biblioteca deben publicarse, tu código no",
};

/**
 * Alertas de licencia y de salud del repositorio de una dependencia directa de producción.
 * No es asesoría legal: señala qué revisar.
 */
export function metadataAlerts(dep: Dependency, meta: PackageMetadata): HealthAlert[] {
  const out: HealthAlert[] = [];
  const dependency = { name: dep.name, ecosystem: dep.ecosystem, version: dep.resolved, direct: dep.direct };
  if (meta.licenses.length) {
    // Varias entradas se aplican todas: manda la más restrictiva.
    const cls = meta.licenses
      .map(expressionClass)
      .reduce((a, b) => (rank(b) > rank(a) ? b : a), "permissive" as LicenseClass);
    if (cls !== "permissive")
      out.push({
        kind: "license",
        level: cls === "restricted" ? "high" : cls === "strong" ? "warning" : "info",
        dependency,
        message: `${dep.name} ${dep.resolved} usa ${meta.licenses.join(", ")}: ${LICENSE_TEXT[cls]}`,
        source: "deps.dev",
      });
  }
  const sc = meta.scorecard;
  if (sc) {
    const url = `https://scorecard.dev/viewer/?uri=${encodeURIComponent(sc.repo)}`;
    if (sc.maintained === 0)
      out.push({
        kind: "unmaintained",
        level: "warning",
        dependency,
        message: `${dep.name}: su repositorio (${sc.repo}) no muestra actividad de mantenimiento en los últimos 90 días o está archivado (OpenSSF Scorecard, ${sc.date})`,
        source: "deps.dev",
        url,
      });
    else if (sc.score < 4)
      out.push({
        kind: "low-scorecard",
        level: "info",
        dependency,
        message: `${dep.name}: su repositorio (${sc.repo}) tiene una nota OpenSSF Scorecard de ${sc.score}/10 (prácticas de seguridad débiles)`,
        source: "deps.dev",
        url,
      });
  }
  return out;
}

// ---------- GitHub Actions sin fijar ----------

/**
 * Acciones de GitHub fijadas por rama (cambian sin aviso: `warning`) o por etiqueta (se pueden
 * mover, como en el ataque a tj-actions/changed-files de 2025: `info`). Las de GitHub
 * (actions/*, github/*) por etiqueta se aceptan. Una alerta por acción y referencia.
 */
export function unpinnedActionAlerts(deps: Dependency[]): HealthAlert[] {
  const out = new Map<string, HealthAlert>();
  for (const d of deps) {
    if (d.ecosystem !== "GitHub Actions" || /^[0-9a-f]{40}$/i.test(d.declared)) continue;
    const branch = !/^v?\d+(\.\d+){0,2}$/.test(d.declared);
    const owner = d.name.split("/")[0]!.toLowerCase();
    if (!branch && (owner === "actions" || owner === "github")) continue;
    const key = `${d.name.toLowerCase()}@${d.declared}`;
    if (out.has(key)) continue;
    out.set(key, {
      kind: "unpinned-action",
      level: branch ? "warning" : "info",
      dependency: { name: d.name, ecosystem: d.ecosystem, version: d.resolved, direct: true },
      message: branch
        ? `${d.sourceFile} usa ${d.name}@${d.declared}: una rama cambia sin aviso y ejecuta código nuevo en tu CI; fíjala por SHA`
        : `${d.sourceFile} usa ${d.name}@${d.declared}: una etiqueta se puede mover a otro código; fíjala por SHA (uses: ${d.name}@<sha> # ${d.declared})`,
      source: "depscan",
      url: "https://docs.github.com/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions#using-third-party-actions",
    });
  }
  return [...out.values()];
}
