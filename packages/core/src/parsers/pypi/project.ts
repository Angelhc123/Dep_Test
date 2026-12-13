import {
  parseToml,
  tomlArray,
  tomlString,
  tomlTable,
  type TomlTable,
  type TomlValue,
} from "../formats/toml.js";
import { walkGraph, type GraphNode, type GraphPackage, type GraphRoot } from "../graph.js";
import { normalizePyName, parseRequirementLine } from "./requirements.js";

/**
 * Proyectos Python además de requirements.txt:
 * - manifiestos: pyproject.toml (PEP 621, PEP 735, Poetry, PDM, uv) y Pipfile;
 * - lockfiles: poetry.lock, uv.lock, pdm.lock y Pipfile.lock.
 */

export interface PyDeclared {
  name: string;
  /** Especificador ("==1.2.3", ">=2,<3", "^1.2" de Poetry). */
  specifier: string;
  dev: boolean;
  /** Motivo si no apunta al índice (git, ruta, URL). */
  nonRegistry?: string;
}

const DEV_GROUP = /^(dev|test|tests|testing|lint|docs|typing)$/i;

/** Requisitos PEP 508 ("requests>=2") de una lista. */
function pep508(list: TomlValue[], file: string, dev: boolean, out: PyDeclared[], warnings: string[]) {
  list.forEach((v, i) => {
    if (typeof v !== "string") return; // {include-group = "x"} (PEP 735) u otros
    const r = parseRequirementLine(v, file, i + 1);
    if (typeof r === "string") warnings.push(`${file}: ${r}`);
    else
      out.push({
        name: r.name,
        specifier: r.specifier,
        dev,
        ...(r.nonRegistry ? { nonRegistry: r.nonRegistry } : {}),
      });
  });
}

/**
 * Rangos de Poetry a PEP 440: "^1.2.3" → ">=1.2.3,<2.0.0", "^0.2.3" → ">=0.2.3,<0.3.0",
 * "~1.2.3" → ">=1.2.3,<1.3.0" y "1.2.3" (versión sola) → "==1.2.3". El resto queda igual.
 */
export function poetryToPep440(spec: string): string {
  const s = spec.trim();
  const m = /^([\^~])\s*(\d+(?:\.\d+)*)$/.exec(s);
  if (m) {
    const parts = m[2]!.split(".").map(Number);
    while (parts.length < 3) parts.push(0);
    let upper: number[];
    if (m[1] === "~") upper = m[2]!.includes(".") ? [parts[0]!, parts[1]! + 1, 0] : [parts[0]! + 1, 0, 0];
    else {
      const first = parts.findIndex((p) => p !== 0);
      const i = first === -1 ? parts.length - 1 : first;
      upper = parts.map((p, j) => (j < i ? p : j === i ? p + 1 : 0));
    }
    return `>=${m[2]},<${upper.join(".")}`;
  }
  if (/^\d+(\.\d+)*$/.test(s)) return `==${s}`;
  return s;
}

/** Poetry / Pipfile: nombre = "^1.2" | "*" | { version = "…", git = "…", path = "…" }. */
function tableDeps(t: TomlTable, dev: boolean, out: PyDeclared[]) {
  for (const [raw, v] of Object.entries(t)) {
    if (raw.toLowerCase() === "python") continue;
    const name = normalizePyName(raw);
    if (typeof v === "string") {
      out.push({ name, specifier: v === "*" ? "" : poetryToPep440(v), dev });
      continue;
    }
    // Varias restricciones según el entorno: se toma la primera.
    const spec = tomlTable(Array.isArray(v) ? v[0] : v);
    const local = spec.git ? "repositorio git" : spec.path ? "ruta local" : spec.url ? "URL" : undefined;
    const version = tomlString(spec.version);
    out.push({
      name,
      specifier: !version || version === "*" ? "" : poetryToPep440(version),
      dev,
      ...(local ? { nonRegistry: local } : {}),
    });
  }
}

/** Dependencias declaradas en pyproject.toml (todas las convenciones conocidas). */
export function parsePyproject(
  text: string,
  file = "pyproject.toml",
): { deps: PyDeclared[]; warnings: string[] } {
  const doc = parseToml(text);
  const deps: PyDeclared[] = [];
  const warnings: string[] = [];
  const project = tomlTable(doc.project);
  pep508(tomlArray(project.dependencies), file, false, deps, warnings);
  for (const [group, list] of Object.entries(tomlTable(project["optional-dependencies"])))
    pep508(tomlArray(list), file, DEV_GROUP.test(group), deps, warnings);
  // PEP 735: [dependency-groups] (uv, pdm, pip ≥ 25.1)
  for (const list of Object.values(tomlTable(doc["dependency-groups"])))
    pep508(tomlArray(list), file, true, deps, warnings); // los grupos no se instalan por defecto

  const tool = tomlTable(doc.tool);
  const poetry = tomlTable(tool.poetry);
  tableDeps(tomlTable(poetry.dependencies), false, deps);
  tableDeps(tomlTable(poetry["dev-dependencies"]), true, deps);
  for (const [group, g] of Object.entries(tomlTable(poetry.group)))
    tableDeps(tomlTable(tomlTable(g).dependencies), group !== "main", deps);
  for (const list of Object.values(tomlTable(tomlTable(tool.pdm)["dev-dependencies"])))
    pep508(tomlArray(list), file, true, deps, warnings);
  pep508(tomlArray(tomlTable(tool.uv)["dev-dependencies"]), file, true, deps, warnings);

  // La misma dependencia puede aparecer en varias secciones: producción gana.
  const byName = new Map<string, PyDeclared>();
  for (const d of deps) {
    const prev = byName.get(d.name);
    if (!prev || (prev.dev && !d.dev)) byName.set(d.name, d);
  }
  return { deps: [...byName.values()], warnings };
}

export function parsePipfile(text: string): PyDeclared[] {
  const doc = parseToml(text);
  const deps: PyDeclared[] = [];
  tableDeps(tomlTable(doc.packages), false, deps);
  tableDeps(tomlTable(doc["dev-packages"]), true, deps);
  return deps;
}

// ---------- Lockfiles ----------

export interface PyLockInfo {
  format: "poetry" | "uv" | "pdm" | "pipfile";
  packages: GraphPackage[];
  warnings: string[];
}

function lockFromNodes(
  format: PyLockInfo["format"],
  nodes: Map<string, GraphNode>,
  roots: GraphRoot[],
): PyLockInfo {
  const find = (name: string) => {
    const k = normalizePyName(name);
    return nodes.has(k) ? k : undefined;
  };
  const warnings: string[] = [];
  const { packages } = walkGraph(roots, nodes, find);
  const missing = roots.filter((r) => !find(r.name));
  if (missing.length)
    warnings.push(
      `${missing.length} dependencia(s) declaradas no están en el lockfile (¿lockfile desactualizado?): ${missing
        .slice(0, 5)
        .map((r) => r.name)
        .join(", ")}`,
    );
  return { format, packages, warnings };
}

/** Nombre del requisito PEP 508 o de la tabla de dependencias. */
const depName = (s: string) => normalizePyName(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(s)?.[1] ?? s);

/** poetry.lock: [[package]] con [package.dependencies] nombre = "rango". */
export function parsePoetryLock(text: string, roots: GraphRoot[]): PyLockInfo {
  const nodes = new Map<string, GraphNode>();
  for (const p of tomlArray(parseToml(text).package).map(tomlTable)) {
    const name = tomlString(p.name);
    const version = tomlString(p.version);
    if (!name || !version) continue;
    const deps: Record<string, string> = {};
    for (const [d, v] of Object.entries(tomlTable(p.dependencies)))
      deps[normalizePyName(d)] = typeof v === "string" ? v : (tomlString(tomlTable(v).version) ?? "");
    nodes.set(normalizePyName(name), { name: normalizePyName(name), version, deps });
  }
  return lockFromNodes("poetry", nodes, roots);
}

/** pdm.lock: [[package]] con dependencies = ["x>=1", …]. */
export function parsePdmLock(text: string, roots: GraphRoot[]): PyLockInfo {
  const nodes = new Map<string, GraphNode>();
  for (const p of tomlArray(parseToml(text).package).map(tomlTable)) {
    const name = tomlString(p.name);
    const version = tomlString(p.version);
    if (!name || !version) continue;
    const deps: Record<string, string> = {};
    for (const d of tomlArray(p.dependencies)) if (typeof d === "string") deps[depName(d)] = d;
    nodes.set(normalizePyName(name), { name: normalizePyName(name), version, deps });
  }
  return lockFromNodes("pdm", nodes, roots);
}

/**
 * uv.lock: [[package]] con dependencies = [{ name = "x" }]. El propio proyecto es el paquete
 * con source virtual o editable ("."): sus dependencias son las directas (y las de desarrollo,
 * [package.dev-dependencies]). Si no hay roots declarados, se usan esas.
 */
export function parseUvLock(text: string, declared: GraphRoot[]): PyLockInfo {
  const nodes = new Map<string, GraphNode>();
  const projectRoots: GraphRoot[] = [];
  const namesOf = (v: TomlValue | undefined) =>
    tomlArray(v)
      .map((d) => tomlString(tomlTable(d).name))
      .filter((n): n is string => Boolean(n));
  for (const p of tomlArray(parseToml(text).package).map(tomlTable)) {
    const name = tomlString(p.name);
    if (!name) continue;
    const source = tomlTable(p.source);
    const local =
      source.virtual !== undefined || source.editable !== undefined || source.directory !== undefined;
    const deps: Record<string, string> = {};
    for (const d of namesOf(p.dependencies)) deps[normalizePyName(d)] = "";
    for (const list of Object.values(tomlTable(p["optional-dependencies"])))
      for (const d of namesOf(list)) deps[normalizePyName(d)] ??= "";
    if (local) {
      // Paquete del propio proyecto (o de un workspace): no está en el índice.
      for (const d of Object.keys(deps)) projectRoots.push({ name: d, range: "", dev: false });
      for (const list of Object.values(tomlTable(p["dev-dependencies"])))
        for (const d of namesOf(list)) projectRoots.push({ name: normalizePyName(d), range: "", dev: true });
      continue;
    }
    const version = tomlString(p.version);
    if (version) nodes.set(normalizePyName(name), { name: normalizePyName(name), version, deps });
  }
  return lockFromNodes("uv", nodes, declared.length ? declared : projectRoots);
}

/**
 * Pipfile.lock (JSON): "default" y "develop" con nombre → { version: "==1.2.3" }. No trae el
 * grafo: las que figuran en el Pipfile son directas; el resto, transitivas sin cadena conocida.
 */
export function parsePipfileLock(text: string, declared: GraphRoot[]): PyLockInfo {
  let doc: Record<string, Record<string, { version?: string }>>;
  try {
    doc = JSON.parse(text) as typeof doc;
  } catch (e) {
    throw new Error(`Pipfile.lock no es JSON válido: ${(e as Error).message}`);
  }
  const direct = new Set(declared.map((r) => normalizePyName(r.name)));
  const packages: GraphPackage[] = [];
  const seen = new Set<string>();
  for (const [section, dev] of [
    ["default", false],
    ["develop", true],
  ] as const) {
    for (const [raw, info] of Object.entries(doc[section] ?? {})) {
      const name = normalizePyName(raw);
      const version = info?.version?.replace(/^==/, "");
      if (!version || seen.has(name)) continue; // sin versión: git/ruta local
      seen.add(name);
      packages.push({ name, version, direct: direct.has(name) || !declared.length, dev, path: [name] });
    }
  }
  return { format: "pipfile", packages, warnings: [] };
}
