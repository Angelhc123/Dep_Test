import type { Declared } from "../../ecosystems/common.js";
import { parseToml, tomlArray, tomlString, tomlTable, type TomlValue } from "../formats/toml.js";

/**
 * Java, Kotlin, Android, Scala y Clojure (ecosistema Maven de OSV, nombres "grupo:artefacto").
 * Gradle y Maven son programas: sin lockfile no se puede saber con certeza qué versión
 * instalan. Aquí solo se leen las coordenadas declaradas; las transitivas las completa
 * deps.dev (ver resolver/resolve.ts) o, si existe, gradle.lockfile.
 */

export interface MavenRead {
  deps: Declared[];
  warnings: string[];
}

const BOM_NOTE = "versión gestionada por un BOM, el POM padre o un plugin";

// ---------- pom.xml ----------

const tag = (xml: string, name: string) => new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(xml)?.[1];

function blocks(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]!);
}

/** Sustituye ${propiedad}; devuelve null si queda alguna sin resolver. */
function interpolate(value: string, props: Record<string, string>): string | null {
  let out = value;
  for (let i = 0; i < 5 && out.includes("${"); i++)
    out = out.replace(/\$\{([^}]+)\}/g, (all, k: string) => props[k] ?? all);
  return out.includes("${") ? null : out;
}

export function readPom(text: string): MavenRead {
  const xml = text.replace(/<!--[\s\S]*?-->/g, "");
  const warnings: string[] = [];
  const props: Record<string, string> = {};
  for (const p of blocks(xml, "properties"))
    for (const m of p.matchAll(/<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g)) props[m[1]!] = m[2]!;
  const parent = blocks(xml, "parent")[0];
  // Sin el padre, project.version es la propia (o la del padre si no la declara).
  const body = xml.replace(/<parent\b[\s\S]*?<\/parent>/, "");
  const ownVersion = tag(
    body.replace(/<(dependencies|build|profiles|dependencyManagement)\b[\s\S]*?<\/\1>/g, ""),
    "version",
  );
  const parentVersion = parent ? tag(parent, "version") : undefined;
  if (ownVersion ?? parentVersion) props["project.version"] = (ownVersion ?? parentVersion)!;
  if (parentVersion) props["project.parent.version"] = parentVersion;

  // dependencyManagement: versiones por defecto y BOM importados.
  const managed = new Map<string, string>();
  const dm = blocks(xml, "dependencyManagement").join("\n");
  let boms = 0;
  for (const d of blocks(dm, "dependency")) {
    const ga = `${tag(d, "groupId")}:${tag(d, "artifactId")}`;
    const v = tag(d, "version");
    if (tag(d, "scope") === "import") boms++;
    else if (v) managed.set(ga, v);
  }
  const main = xml.replace(/<(dependencyManagement|build|profiles)\b[\s\S]*?<\/\1>/g, "");
  const deps: Declared[] = [];
  let unresolved = 0;
  for (const d of blocks(main, "dependency")) {
    const g = tag(d, "groupId");
    const a = tag(d, "artifactId");
    if (!g || !a) continue;
    const scope = tag(d, "scope") ?? "compile";
    if (scope === "system" || scope === "import") continue;
    const name = interpolate(`${g}:${a}`, props) ?? `${g}:${a}`;
    const raw = tag(d, "version") ?? managed.get(name);
    const version = raw ? interpolate(raw, props) : null;
    if (!version) unresolved++;
    deps.push({
      name,
      range: version ?? "",
      dev: scope === "test",
      ...(version ? {} : { nonRegistry: BOM_NOTE }),
    });
  }
  if (unresolved)
    warnings.push(
      `${unresolved} dependencia(s) sin versión en el archivo (${boms ? "BOM importado" : parent ? "POM padre" : "propiedad externa"}): genera un lockfile o usa "mvn dependency:tree"`,
    );
  return { deps, warnings };
}

// ---------- Gradle ----------

/** Catálogo de versiones (gradle/libs.versions.toml): accesor "libs.x.y" → coordenadas. */
export function readVersionCatalog(text: string): Map<string, string> {
  const doc = parseToml(text);
  const versions = tomlTable(doc.versions);
  const versionOf = (v: TomlValue | undefined): string | undefined => {
    if (typeof v === "string") return v;
    const t = tomlTable(v);
    if (t.ref) return versionOf(versions[tomlString(t.ref) ?? ""]);
    return tomlString(t.strictly) ?? tomlString(t.require) ?? tomlString(t.prefer);
  };
  const out = new Map<string, string>();
  const accessor = (alias: string) => alias.replace(/[-_.]/g, ".").toLowerCase();
  for (const [alias, v] of Object.entries(tomlTable(doc.libraries))) {
    let coord: string | undefined;
    if (typeof v === "string") coord = v;
    else {
      const t = tomlTable(v);
      const module =
        tomlString(t.module) ??
        (t.group && t.name ? `${tomlString(t.group)}:${tomlString(t.name)}` : undefined);
      const version = versionOf(t.version);
      if (module) coord = version ? `${module}:${version}` : module;
    }
    if (coord) out.set(`libs.${accessor(alias)}`, coord);
  }
  for (const [name, list] of Object.entries(tomlTable(doc.bundles))) {
    const members = tomlArray(list)
      .map((a) => out.get(`libs.${accessor(String(a))}`))
      .filter(Boolean);
    out.set(`libs.bundles.${accessor(name)}`, members.join("|"));
  }
  return out;
}

const CONFIGS =
  "implementation|api|compileOnly|runtimeOnly|annotationProcessor|kapt|ksp|compile|runtime|testImplementation|testRuntimeOnly|testCompileOnly|testAnnotationProcessor|testCompile|androidTestImplementation|debugImplementation|releaseImplementation|kaptTest|kspTest|implementationDependenciesMetadata";
const isTestConfig = (c: string) => /^(test|androidTest)|Test$/.test(c);

/** Variables de versión: val x = "1", def x = '1', ext.x = "1", x = "1" (bloque ext) y gradle.properties. */
function gradleVariables(text: string, properties: string | undefined): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of (properties ?? "").split(/\r?\n/)) {
    const m = /^\s*([\w.-]+)\s*[=:]\s*(.+?)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith("#")) vars[m[1]!] = m[2]!;
  }
  for (const m of text.matchAll(
    /(?:\b(?:val|var|def)\s+|\bext\.|extra\[")?([A-Za-z_][\w]*)"?\]?\s*(?:by\s+extra\()?\s*=\s*["']([^"'$\n]+)["']/g,
  ))
    vars[m[1]!] = m[2]!;
  return vars;
}

export function readGradleBuild(text: string, catalog: Map<string, string>, properties?: string): MavenRead {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/.*$/gm, "$1");
  const vars = gradleVariables(src, properties);
  const deps: Declared[] = [];
  const warnings: string[] = [];
  let unresolved = 0;
  const add = (coord: string, config: string) => {
    const [g, a, rawVersion] = coord.split(":");
    if (!g || !a) return;
    const v = rawVersion
      ?.replace(/@\w+$/, "")
      .replace(/\$\{?([\w.]+)\}?/g, (all, k: string) => vars[k] ?? vars[k.split(".").at(-1)!] ?? all);
    const version = v && !v.includes("$") && !/^[+]$|latest\./.test(v) ? v : "";
    if (!version) unresolved++;
    deps.push({
      name: `${g}:${a}`,
      range: version,
      dev: isTestConfig(config),
      ...(version ? {} : { nonRegistry: BOM_NOTE }),
    });
  };
  const call = new RegExp(`\\b(${CONFIGS})\\b\\s*\\(?\\s*(?:(?:enforcedPlatform|platform)\\s*\\(\\s*)?`, "g");
  for (const m of src.matchAll(call)) {
    const config = m[1]!;
    const rest = src.slice(m.index + m[0].length, m.index + m[0].length + 300);
    const str = /^["']([^"'\s]+:[^"'\s]+)["']/.exec(rest);
    if (str) {
      add(str[1]!, config);
      continue;
    }
    const named =
      /^group\s*[=:]\s*["']([^"']+)["']\s*,\s*name\s*[=:]\s*["']([^"']+)["']\s*(?:,\s*version\s*[=:]\s*["']([^"']+)["'])?/.exec(
        rest,
      );
    if (named) {
      add(`${named[1]}:${named[2]}:${named[3] ?? ""}`, config);
      continue;
    }
    const ref = /^(libs(?:\.[\w]+)+)/.exec(rest);
    if (ref) {
      const coord = catalog.get(ref[1]!.toLowerCase().replace(/\.get\(\)$/, ""));
      if (coord) for (const c of coord.split("|").filter(Boolean)) add(c, config);
      else warnings.push(`referencia ${ref[1]} sin entrada en el catálogo de versiones`);
    }
  }
  if (unresolved)
    warnings.push(
      `${unresolved} dependencia(s) sin versión en el archivo (BOM, plugin o variable externa): genera gradle.lockfile con "gradle dependencies --write-locks"`,
    );
  // La misma dependencia en varias configuraciones: producción gana.
  const byName = new Map<string, Declared>();
  for (const d of deps) if (!byName.has(d.name) || (byName.get(d.name)!.dev && !d.dev)) byName.set(d.name, d);
  return { deps: [...byName.values()], warnings };
}

/** gradle.lockfile: "grupo:artefacto:versión=config1,config2". Incluye todas las transitivas. */
export function readGradleLockfile(text: string): { name: string; version: string; dev: boolean }[] {
  const out: { name: string; version: string; dev: boolean }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^([^#=\s:]+):([^=\s:]+):([^=\s:]+)=(.*)$/.exec(line.trim());
    if (!m) continue;
    const configs = m[4]!.split(",").filter(Boolean);
    out.push({
      name: `${m[1]}:${m[2]}`,
      version: m[3]!,
      dev: configs.length > 0 && configs.every(isTestConfig),
    });
  }
  return out;
}

// ---------- sbt y Clojure ----------

export function readSbt(text: string): MavenRead {
  const warnings: string[] = [];
  const scalaVersion = /scalaVersion\s*:=\s*"([^"]+)"/.exec(text)?.[1];
  const binary = scalaVersion
    ? scalaVersion.startsWith("3")
      ? "3"
      : scalaVersion.split(".").slice(0, 2).join(".")
    : "2.13";
  if (!scalaVersion && /%%/.test(text))
    warnings.push('sin scalaVersion: se asume Scala 2.13 para las dependencias "%%"');
  const deps: Declared[] = [];
  const re = /"([^"]+)"\s*(%%%?|%)\s*"([^"]+)"\s*%\s*"([^"]+)"(\s*%\s*(Test|"test"|IntegrationTest|"it"))?/g;
  for (const m of text.matchAll(re)) {
    const artifact = m[2] === "%" ? m[3]! : `${m[3]}_${binary}`;
    deps.push({ name: `${m[1]}:${artifact}`, range: m[4]!, dev: Boolean(m[5]) });
  }
  return { deps, warnings };
}

/** Clojure: "grupo/artefacto" (o un solo símbolo, que es grupo y artefacto a la vez). */
const cljName = (sym: string) => (sym.includes("/") ? sym.replace("/", ":") : `${sym}:${sym}`);

export function readDepsEdn(text: string): MavenRead {
  const aliasesAt = text.search(/:aliases\b/);
  const deps: Declared[] = [];
  for (const m of text.matchAll(/([\w.$-]+(?:\/[\w.$-]+)?)\s*\{\s*:mvn\/version\s+"([^"]+)"/g))
    deps.push({ name: cljName(m[1]!), range: m[2]!, dev: aliasesAt !== -1 && m.index > aliasesAt });
  return { deps, warnings: [] };
}

export function readProjectClj(text: string): MavenRead {
  const profilesAt = text.search(/:profiles\b/);
  const deps: Declared[] = [];
  for (const m of text.matchAll(/\[\s*([\w.$-]+(?:\/[\w.$-]+)?)\s+"([^"]+)"/g)) {
    if (m[1] === "defproject") continue;
    deps.push({ name: cljName(m[1]!), range: m[2]!, dev: profilesAt !== -1 && m.index > profilesAt });
  }
  // La primera coincidencia puede ser el propio proyecto: (defproject nombre "versión" …)
  const self = /\(defproject\s+([\w.$/-]+)\s+"([^"]+)"/.exec(text);
  return { deps: deps.filter((d) => !self || d.name !== cljName(self[1]!)), warnings: [] };
}
