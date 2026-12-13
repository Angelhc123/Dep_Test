import type { Dependency, Remediation } from "../domain/types.js";
import {
  readDepsEdn,
  readGradleBuild,
  readGradleLockfile,
  readPom,
  readProjectClj,
  readSbt,
  readVersionCatalog,
  type MavenRead,
} from "../parsers/langs/maven.js";
import {
  readCentralVersions,
  readNugetLock,
  readPackagesConfig,
  readProjectFile,
} from "../parsers/langs/nuget.js";
import { httpJson, httpText } from "../sources/http.js";
import type { PackageInfo } from "../sources/ports.js";
import {
  compareMaven,
  compareSemverLike,
  dialectScheme,
  isMavenVersion,
  isSemverLike,
  isStableMaven,
  isStableSemverLike,
} from "../versions/dialects.js";
import type { Declared } from "./common.js";
import type { EcosystemPlugin, RemediationPlan, ResolveContext } from "./types.js";

/**
 * Fase 5: Java/Kotlin/Android/Scala/Clojure (Maven) y .NET (NuGet). Sin lockfile, Maven
 * pide las transitivas a deps.dev (ctx.expand); NuGet solo ve las directas.
 */

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const inDir = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** Primer archivo `rel` en la carpeta o sus ancestros (catálogo de Gradle, versiones centrales…). */
function nearest(ctx: ResolveContext, dir: string, rel: string): string | undefined {
  for (let d: string | null = dir; d !== null; d = d ? dirOf(d) : null) {
    const text = ctx.files.get(inDir(d, rel));
    if (text !== undefined) return text;
    if (!d) break;
  }
  return undefined;
}

const PATCH_NOTE =
  "Si no puedes actualizar, publica el artefacto corregido en tu repositorio interno con otra versión y fuerza esa versión como medida temporal.";

// ---------- Maven ----------

const MAVEN_FILES = new Set([
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "gradle.lockfile",
  "build.sbt",
  "deps.edn",
  "project.clj",
]);
const MAVEN_SUPPORT = new Set(["gradle.properties", "libs.versions.toml"]);

const MAVEN_READERS: [string, (text: string, ctx: ResolveContext, dir: string) => MavenRead][] = [
  ["pom.xml", (t) => readPom(t)],
  ["build.gradle.kts", (t, ctx, dir) => gradle(t, ctx, dir)],
  ["build.gradle", (t, ctx, dir) => gradle(t, ctx, dir)],
  ["build.sbt", (t) => readSbt(t)],
  ["deps.edn", (t) => readDepsEdn(t)],
  ["project.clj", (t) => readProjectClj(t)],
];

function gradle(text: string, ctx: ResolveContext, dir: string): MavenRead {
  const catalogText = nearest(ctx, dir, "gradle/libs.versions.toml");
  let catalog = new Map<string, string>();
  const warnings: string[] = [];
  if (catalogText) {
    try {
      catalog = readVersionCatalog(catalogText);
    } catch (e) {
      warnings.push(`gradle/libs.versions.toml: ${(e as Error).message}`);
    }
  }
  const r = readGradleBuild(text, catalog, nearest(ctx, dir, "gradle.properties"));
  return { deps: r.deps, warnings: [...warnings, ...r.warnings] };
}

function resolveMaven(ctx: ResolveContext) {
  const { files, out, includeDev } = ctx;
  const dirs = [...new Set(ctx.paths.filter((p) => MAVEN_FILES.has(baseOf(p))).map(dirOf))].sort((a, b) =>
    a.localeCompare(b),
  );
  for (const dir of dirs) {
    const declared = new Map<string, { d: Declared; file: string }>();
    for (const [name, read] of MAVEN_READERS) {
      const path = inDir(dir, name);
      const text = files.get(path);
      if (text === undefined) continue;
      try {
        const r = read(text, ctx, dir);
        out.manifests.push(path);
        out.warnings.push(...r.warnings.map((w) => `${path}: ${w}`));
        for (const d of r.deps) if (!declared.has(d.name)) declared.set(d.name, { d, file: path });
      } catch (e) {
        out.warnings.push(`${path}: ${(e as Error).message}`);
      }
    }
    const lockPath = inDir(dir, "gradle.lockfile");
    const lockText = files.get(lockPath);
    if (lockText !== undefined) {
      out.manifests.push(lockPath);
      for (const p of readGradleLockfile(lockText)) {
        if (!includeDev && p.dev) continue;
        const decl = declared.get(p.name);
        out.dependencies.push({
          name: p.name,
          ecosystem: "Maven",
          declared: decl?.d.range ?? "",
          resolved: p.version,
          resolution: "lockfile",
          direct: decl !== undefined || declared.size === 0,
          dev: p.dev,
          path: [p.name],
          sourceFile: lockPath,
        });
      }
      continue;
    }
    if (!declared.size) continue;
    out.warnings.push(
      `${[...new Set([...declared.values()].map((x) => x.file))].join(", ")}: sin lockfile, se usan las versiones declaradas y las transitivas de deps.dev`,
    );
    for (const { d, file } of declared.values()) {
      if (!includeDev && d.dev) continue;
      const dep = ctx.unresolved(
        {
          name: d.name,
          ecosystem: "Maven",
          declared: d.range,
          direct: true,
          dev: d.dev,
          path: [d.name],
          sourceFile: file,
        },
        d.range,
        d.nonRegistry ?? null,
      );
      out.dependencies.push(dep);
      if (dep.resolved) ctx.expand.push(dep);
    }
  }
}

function mavenRemediation({ dep, recommended }: { dep: Dependency; recommended: string }): RemediationPlan {
  const [g, a] = dep.name.split(":");
  const file = baseOf(dep.sourceFile);
  const commands: Remediation["commands"] = [];
  let snippet: Remediation["snippet"];
  if (file === "pom.xml") {
    const xml = `<dependency>\n  <groupId>${g}</groupId>\n  <artifactId>${a}</artifactId>\n  <version>${recommended}</version>\n</dependency>`;
    snippet = dep.direct
      ? {
          file: dep.sourceFile,
          language: "xml",
          content: xml,
          note: "Cambia la versión en <dependencies> (o en la propiedad que la define).",
        }
      : {
          file: dep.sourceFile,
          language: "xml",
          content: `<dependencyManagement>\n  <dependencies>\n${xml.replace(/^/gm, "    ")}\n  </dependencies>\n</dependencyManagement>`,
          note: "Fuerza la versión de la transitiva con dependencyManagement y prueba la aplicación.",
        };
    commands.push({ label: "Verificar", command: `mvn dependency:tree -Dincludes=${g}:${a}` });
  } else if (file === "build.sbt") {
    snippet = {
      file: dep.sourceFile,
      language: "scala",
      content: dep.direct
        ? `"${g}" % "${a}" % "${recommended}"`
        : `dependencyOverrides += "${g}" % "${a}" % "${recommended}"`,
      note: dep.direct ? "Cambia la versión en libraryDependencies." : "Fuerza la versión de la transitiva.",
    };
    commands.push({ label: "Verificar", command: `sbt "whatDependsOn ${g} ${a}"` });
  } else if (file === "deps.edn" || file === "project.clj") {
    snippet = {
      file: dep.sourceFile,
      language: "clojure",
      content:
        file === "deps.edn" ? `${g}/${a} {:mvn/version "${recommended}"}` : `[${g}/${a} "${recommended}"]`,
      note: dep.direct
        ? "Cambia la versión declarada."
        : "Declárala como dependencia directa para fijar la versión.",
    };
  } else {
    // Gradle (build.gradle, build.gradle.kts, gradle.lockfile)
    snippet = dep.direct
      ? {
          file: dep.sourceFile,
          language: "kotlin",
          content: `implementation("${g}:${a}:${recommended}")`,
          note: "Cambia la versión (o la del catálogo libs.versions.toml).",
        }
      : {
          file: dep.sourceFile.replace(/gradle\.lockfile$/, "build.gradle.kts"),
          language: "kotlin",
          content: `dependencies {\n  constraints {\n    implementation("${g}:${a}:${recommended}") {\n      because("versión con la corrección de seguridad")\n    }\n  }\n}`,
          note: "Sube la transitiva con una restricción de versión de Gradle.",
        };
    if (file === "gradle.lockfile")
      commands.push({ label: "Regenerar el lockfile", command: "./gradlew dependencies --write-locks" });
    commands.push({
      label: "Verificar",
      command: `./gradlew dependencyInsight --dependency ${a} --configuration runtimeClasspath`,
    });
  }
  return { commands, snippet };
}

export const mavenPlugin: EcosystemPlugin = {
  id: "Maven",
  label: "Maven (Java/Kotlin/Android)",
  osvName: "Maven",
  purlType: "maven",
  shortTag: " (java)",
  versions: dialectScheme({
    compare: compareMaven,
    isValid: isMavenVersion,
    isStable: isStableMaven,
    bare: "exact",
    tilde: "npm",
    comma: "and",
  }),
  normalizeName: (n) => n,
  isManifest: (path) =>
    MAVEN_FILES.has(baseOf(path)) ||
    (MAVEN_SUPPORT.has(baseOf(path)) &&
      (baseOf(path) !== "libs.versions.toml" || /(^|\/)gradle\/libs\.versions\.toml$/.test(path))),
  resolve: resolveMaven,
  registry: {
    async packageInfo(name, http) {
      const [g, a] = name.split(":");
      if (!g || !a) return null;
      const xml = await httpText(
        `https://repo1.maven.org/maven2/${g.replace(/\./g, "/")}/${a}/maven-metadata.xml`,
        http,
      );
      if (xml === null) return null;
      return {
        versions: [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]!),
        deprecated: {},
        yanked: {},
      };
    },
  },
  remediation: mavenRemediation,
  patchNote: PATCH_NOTE,
  installCommand: "./gradlew build --refresh-dependencies",
};

// ---------- NuGet ----------

const isProjectFile = (name: string) => /\.(cs|fs|vb)proj$/i.test(name);
const NUGET_FILES = new Set(["packages.lock.json", "packages.config"]);

function resolveNuget(ctx: ResolveContext) {
  const { files, out, includeDev } = ctx;
  const isNuget = (p: string) => isProjectFile(baseOf(p)) || NUGET_FILES.has(baseOf(p));
  const dirs = [...new Set(ctx.paths.filter(isNuget).map(dirOf))].sort((a, b) => a.localeCompare(b));
  for (const dir of dirs) {
    const centralText = nearest(ctx, dir, "Directory.Packages.props");
    const central = centralText ? readCentralVersions(centralText) : new Map<string, string>();
    const declared: { d: Declared; file: string }[] = [];
    for (const path of ctx.paths.filter((p) => dirOf(p) === dir)) {
      const name = baseOf(path);
      if (!isProjectFile(name) && name !== "packages.config") continue;
      try {
        const deps =
          name === "packages.config"
            ? readPackagesConfig(files.get(path)!)
            : readProjectFile(files.get(path)!, central);
        out.manifests.push(path);
        for (const d of deps) declared.push({ d, file: path });
      } catch (e) {
        out.warnings.push(`${path}: ${(e as Error).message}`);
      }
    }
    const lockPath = inDir(dir, "packages.lock.json");
    const lockText = files.get(lockPath);
    if (lockText !== undefined) {
      try {
        const lock = readNugetLock(
          lockText,
          declared.map((x) => x.d),
        );
        out.manifests.push(lockPath);
        for (const p of lock.packages) {
          if (!includeDev && p.dev) continue;
          out.dependencies.push({
            name: p.name,
            ecosystem: "NuGet",
            declared: "",
            resolved: p.version,
            resolution: "lockfile",
            direct: p.direct,
            dev: p.dev,
            path: p.path,
            sourceFile: lockPath,
            ...(p.requiredBy ? { requiredBy: p.requiredBy } : {}),
          });
        }
        continue;
      } catch (e) {
        out.warnings.push(`${lockPath}: ${(e as Error).message}; se usan solo las referencias del proyecto`);
      }
    }
    if (!declared.length) continue;
    out.warnings.push(
      `${dir || "."}: sin packages.lock.json solo se analizan las referencias directas (activa RestorePackagesWithLockFile)`,
    );
    for (const { d, file } of declared) {
      if (!includeDev && d.dev) continue;
      out.dependencies.push(
        ctx.unresolved(
          {
            name: d.name,
            ecosystem: "NuGet",
            declared: d.range,
            direct: true,
            dev: d.dev,
            path: [d.name],
            sourceFile: file,
          },
          d.range,
          d.nonRegistry ?? null,
        ),
      );
    }
  }
}

interface NugetLeaf {
  catalogEntry?: {
    version?: string;
    listed?: boolean;
    deprecation?: { reasons?: string[]; message?: string; alternatePackage?: { id?: string } };
  };
}
interface NugetPage {
  "@id"?: string;
  items?: NugetLeaf[];
}

export const nugetPlugin: EcosystemPlugin = {
  id: "NuGet",
  label: "NuGet (.NET)",
  osvName: "NuGet",
  purlType: "nuget",
  shortTag: " (.net)",
  versions: dialectScheme({
    compare: compareSemverLike,
    isValid: isSemverLike,
    isStable: isStableSemverLike,
    bare: "minimum",
    tilde: "npm",
    comma: "and",
  }),
  normalizeName: (n) => n.toLowerCase(),
  isManifest: (path) =>
    isProjectFile(baseOf(path)) ||
    NUGET_FILES.has(baseOf(path)) ||
    baseOf(path) === "Directory.Packages.props",
  resolve: resolveNuget,
  registry: {
    async packageInfo(name, http) {
      const id = name.toLowerCase();
      const index = await httpJson<{ items?: NugetPage[] }>(
        `https://api.nuget.org/v3/registration5-gz-semver2/${encodeURIComponent(id)}/index.json`,
        http,
      );
      if (!index?.items) return null;
      const info: PackageInfo = { versions: [], deprecated: {}, yanked: {} };
      for (const page of index.items) {
        const items =
          page.items ?? (page["@id"] ? (await httpJson<NugetPage>(page["@id"], http))?.items : []) ?? [];
        for (const leaf of items) {
          const e = leaf.catalogEntry;
          if (!e?.version) continue;
          const v = e.version.replace(/\+.*$/, "");
          if (e.listed === false) info.yanked[v] = "retirada del listado de NuGet";
          else info.versions.push(v);
          if (e.deprecation) {
            const alt = e.deprecation.alternatePackage?.id;
            info.deprecated[v] = [
              e.deprecation.message ??
                `Deprecado (${(e.deprecation.reasons ?? []).join(", ") || "sin motivo"})`,
              alt ? `usa ${alt}` : "",
            ]
              .filter(Boolean)
              .join("; ");
          }
        }
      }
      return info;
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      {
        label: dep.direct
          ? "Actualizar el paquete"
          : "Fijar la transitiva como referencia directa (o con CentralPackageTransitivePinningEnabled)",
        command: `dotnet add package ${dep.name} --version ${recommended}`,
      },
      { label: "Verificar", command: "dotnet list package --include-transitive --vulnerable" },
    ],
    snippet: {
      file: dep.sourceFile.endsWith("packages.lock.json") ? "*.csproj" : dep.sourceFile,
      language: "xml",
      content: `<PackageReference Include="${dep.name}" Version="${recommended}" />`,
      note: "Si usas versiones centrales, cámbiala en Directory.Packages.props (PackageVersion).",
    },
  }),
  patchNote: PATCH_NOTE,
  installCommand: "dotnet restore",
};
