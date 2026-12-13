import type { Ecosystem } from "../domain/types.js";
import { readPackageResolved, readPackageSwift, readPodfileLock, swiftName } from "../parsers/langs/apple.js";
import { readConanfilePy, readConanfileTxt, readConanLock } from "../parsers/langs/conan.js";
import { readRenvLockBioc } from "../parsers/langs/cran.js";
import { readCabal, readCabalFreeze, readStackLock } from "../parsers/langs/haskell.js";
import { httpJson, httpText } from "../sources/http.js";
import {
  compareGeneric,
  compareSemverLike,
  dialectScheme,
  isGenericVersion,
  isSemverLike,
  isStableGeneric,
  isStableSemverLike,
  type DialectOptions,
} from "../versions/dialects.js";
import { resolveByDirectory, type DirectorySpec } from "./common.js";
import type { EcosystemPlugin, RegistryAdapter, RemediationContext, RemediationPlan } from "./types.js";

/**
 * Fase 6: iOS/macOS (Swift Package Manager y CocoaPods), Haskell (Hackage), C/C++ (Conan)
 * y R de Bioconductor. CocoaPods es el único ecosistema que no está en OSV: lo descubre
 * OSS Index (discovery: "ossindex").
 */

const SEMVER = { compare: compareSemverLike, isValid: isSemverLike, isStable: isStableSemverLike };
const GENERIC = { compare: compareGeneric, isValid: isGenericVersion, isStable: isStableGeneric };
const PATCH_NOTE =
  "Si no puedes actualizar, aplica el parche de la corrección en una copia propia del paquete como medida temporal.";

interface Def {
  id: Ecosystem;
  label: string;
  purlType: string;
  shortTag: string;
  discovery?: "osv" | "ossindex" | "osv-package";
  versions: DialectOptions;
  normalizeName?: (n: string) => string;
  files: Omit<DirectorySpec, "ecosystem">;
  registry?: RegistryAdapter;
  remediation(ctx: RemediationContext): RemediationPlan;
  installCommand: string;
}

function plugin(def: Def): EcosystemPlugin {
  const normalizeName = def.normalizeName ?? ((n: string) => n);
  const names = new Set([...def.files.manifests, ...def.files.locks]);
  return {
    id: def.id,
    label: def.label,
    osvName: def.id,
    ...(def.discovery ? { discovery: def.discovery } : {}),
    purlType: def.purlType,
    shortTag: def.shortTag,
    versions: dialectScheme(def.versions),
    normalizeName,
    isManifest: (path) => {
      const base = path.slice(path.lastIndexOf("/") + 1);
      return names.has(base) || (def.files.matchManifest?.(base) ?? false);
    },
    resolve: (ctx) => resolveByDirectory(ctx, { ecosystem: def.id, ...def.files }, normalizeName),
    ...(def.registry ? { registry: def.registry } : {}),
    remediation: def.remediation,
    patchNote: PATCH_NOTE,
    installCommand: def.installCommand,
  };
}

export const swiftPlugin = plugin({
  id: "SwiftURL",
  label: "Swift Package Manager",
  purlType: "swift",
  shortTag: " (swift)",
  versions: { ...SEMVER, bare: "exact", tilde: "npm", comma: "and" },
  normalizeName: (n) => swiftName(n).toLowerCase(),
  files: {
    manifests: ["Package.swift"],
    locks: ["Package.resolved"],
    readManifest: readPackageSwift,
    readLock: readPackageResolved,
    noLockWarning:
      "sin Package.resolved, las versiones exactas no se pueden garantizar (ejecuta swift package resolve)",
  },
  // Sin registro central: las versiones son las etiquetas de git de cada repositorio.
  remediation: ({ dep, recommended }) => ({
    commands: [
      {
        label: "Actualizar el paquete (en Xcode: File › Packages › Update to Latest Package Versions)",
        command: `swift package update ${dep.name.split("/").pop()}`,
      },
    ],
    snippet: {
      file: "Package.swift",
      language: "text",
      content: `.package(url: "https://${dep.name}.git", from: "${recommended}")`,
      note: "Sube la versión mínima del paquete y vuelve a resolver.",
    },
  }),
  installCommand: "swift package resolve",
});

export const cocoapodsPlugin = plugin({
  id: "CocoaPods",
  label: "CocoaPods (iOS)",
  purlType: "cocoapods",
  shortTag: " (pod)",
  discovery: "ossindex",
  versions: { ...GENERIC, bare: "exact", tilde: "pessimistic", comma: "and" },
  files: {
    manifests: [],
    locks: ["Podfile.lock"],
    readLock: (text) => readPodfileLock(text),
    noLockWarning: "",
  },
  registry: {
    async packageInfo(name, http) {
      const res = await httpJson<{ versions?: { name: string }[] }>(
        `https://trunk.cocoapods.org/api/v1/pods/${encodeURIComponent(name)}`,
        http,
      );
      return res?.versions ? { versions: res.versions.map((v) => v.name), deprecated: {}, yanked: {} } : null;
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      { label: "Actualizar el pod", command: `pod update ${dep.name}` },
      { label: "Verificar", command: `grep -A1 "${dep.name} (" Podfile.lock` },
    ],
    snippet: {
      file: "Podfile",
      language: "ruby",
      content: `pod '${dep.name}', '~> ${recommended}'`,
      note: "Sube la versión del pod en el Podfile y ejecuta pod update.",
    },
  }),
  installCommand: "pod install",
});

export const hackagePlugin = plugin({
  id: "Hackage",
  label: "Hackage (Haskell)",
  purlType: "hackage",
  shortTag: " (hs)",
  versions: { ...GENERIC, bare: "exact", tilde: "npm", comma: "and" },
  files: {
    manifests: [],
    matchManifest: (f) => f.endsWith(".cabal"),
    locks: ["cabal.project.freeze", "cabal.freeze", "stack.yaml.lock"],
    readManifest: readCabal,
    readLock: (text, declared, path) =>
      path.endsWith("stack.yaml.lock") ? readStackLock(text, declared) : readCabalFreeze(text, declared),
    noLockWarning:
      "sin cabal.project.freeze ni stack.yaml.lock, las versiones exactas no se pueden garantizar (ejecuta cabal freeze)",
  },
  registry: {
    async packageInfo(name, http) {
      const res = await httpJson<{ "normal-version"?: string[]; "deprecated-version"?: string[] }>(
        `https://hackage.haskell.org/package/${encodeURIComponent(name)}/preferred`,
        { ...http, headers: { Accept: "application/json" } },
      );
      if (!res?.["normal-version"]) return null;
      const deprecated = Object.fromEntries(
        (res["deprecated-version"] ?? []).map((v) => [
          v,
          "versión marcada como obsoleta por los autores en Hackage",
        ]),
      );
      return {
        versions: [...res["normal-version"], ...(res["deprecated-version"] ?? [])],
        deprecated,
        yanked: {},
      };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      { label: "Actualizar la restricción y volver a congelar", command: "cabal update && cabal freeze" },
      { label: "Verificar", command: `cabal list --installed ${dep.name}` },
    ],
    snippet: {
      file: "*.cabal",
      language: "text",
      content: `build-depends: ${dep.name} >=${recommended}`,
      note: "Sube el límite inferior en build-depends (o en stack.yaml/extra-deps si usas Stack).",
    },
  }),
  installCommand: "cabal build --only-dependencies",
});

export const conanPlugin = plugin({
  id: "ConanCenter",
  label: "ConanCenter (C/C++)",
  purlType: "conan",
  shortTag: " (c++)",
  versions: { ...GENERIC, bare: "exact", tilde: "npm", comma: "and" },
  files: {
    manifests: ["conanfile.txt", "conanfile.py"],
    locks: ["conan.lock"],
    readManifest: (text, path) => (path.endsWith(".py") ? readConanfilePy(text) : readConanfileTxt(text)),
    readLock: readConanLock,
    noLockWarning:
      "sin conan.lock, las versiones con rango no se pueden garantizar (ejecuta conan lock create .)",
  },
  registry: {
    async packageInfo(name, http) {
      const yml = await httpText(
        `https://raw.githubusercontent.com/conan-io/conan-center-index/master/recipes/${encodeURIComponent(name)}/config.yml`,
        http,
      );
      if (yml === null) return null;
      const versions = [...yml.matchAll(/^\s+"?([^"\s:]+)"?:\s*$/gm)].map((m) => m[1]!);
      return { versions, deprecated: {}, yanked: {} };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      { label: "Reinstalar con la nueva referencia", command: "conan install . --update --build=missing" },
      { label: "Regenerar el lockfile", command: "conan lock create ." },
    ],
    snippet: {
      file: "conanfile.txt",
      language: "text",
      content: `[requires]\n${dep.name}/${recommended}`,
      note: "Cambia la referencia en conanfile.txt (o self.requires en conanfile.py).",
    },
  }),
  installCommand: "conan install . --build=missing",
});

export const biocPlugin = plugin({
  id: "Bioconductor",
  label: "Bioconductor (R)",
  purlType: "bioconductor",
  shortTag: " (bioc)",
  versions: { ...GENERIC, bare: "exact", tilde: "pessimistic", comma: "and" },
  files: {
    manifests: [],
    locks: ["renv.lock"],
    readLock: (text) => readRenvLockBioc(text),
    noLockWarning: "",
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      { label: "Instalar la versión segura", command: `Rscript -e 'BiocManager::install("${dep.name}")'` },
      { label: "Guardar en renv.lock", command: `Rscript -e 'renv::snapshot()'` },
    ],
    snippet: {
      file: "renv.lock",
      language: "text",
      content: `${dep.name} ${recommended}`,
      note: "Las versiones de Bioconductor van ligadas a su release: puede requerir actualizar la versión de Bioconductor.",
    },
  }),
  installCommand: `Rscript -e "renv::restore()"`,
});
