import type { Ecosystem } from "../domain/types.js";
import { parseToml, tomlTable } from "../parsers/formats/toml.js";
import { readCargoLock, readCargoToml } from "../parsers/langs/cargo.js";
import { readComposerJson, readComposerLock } from "../parsers/langs/composer.js";
import { readDescription, readRenvLock } from "../parsers/langs/cran.js";
import { readGoMod } from "../parsers/langs/go.js";
import { readMixExs, readMixLock } from "../parsers/langs/hex.js";
import { readManifestToml, readProjectToml } from "../parsers/langs/julia.js";
import { readPubspec, readPubspecLock } from "../parsers/langs/pub.js";
import { readGemfile, readGemfileLock } from "../parsers/langs/ruby.js";
import { httpJson, httpText } from "../sources/http.js";
import type { PackageInfo } from "../sources/ports.js";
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
 * Ecosistemas de la Fase 4: Flutter/Dart (Pub), Go, Rust (crates.io), PHP (Packagist),
 * Ruby (RubyGems), Elixir/Erlang (Hex), R (CRAN) y Julia. Cada uno declara sus archivos,
 * cómo leerlos, su dialecto de versiones, su registro y sus comandos de solución.
 */

const SEMVER = { compare: compareSemverLike, isValid: isSemverLike, isStable: isStableSemverLike };
const GENERIC = { compare: compareGeneric, isValid: isGenericVersion, isStable: isStableGeneric };

type Http = { fetchImpl?: typeof fetch };

interface LangDef {
  id: Ecosystem;
  label: string;
  purlType: string;
  shortTag: string;
  versions: DialectOptions;
  normalizeName?: (n: string) => string;
  files: Omit<DirectorySpec, "ecosystem">;
  registry?: RegistryAdapter;
  remediation(ctx: RemediationContext): RemediationPlan;
  installCommand: string;
}

const PATCH_NOTE =
  "Si no puedes actualizar, aplica el commit de corrección en un fork del paquete y apunta la dependencia a ese fork como medida temporal.";

function plugin(def: LangDef): EcosystemPlugin {
  const normalizeName = def.normalizeName ?? ((n: string) => n);
  const names = new Set([...def.files.manifests, ...def.files.locks]);
  return {
    id: def.id,
    label: def.label,
    osvName: def.id,
    purlType: def.purlType,
    shortTag: def.shortTag,
    versions: dialectScheme(def.versions),
    normalizeName,
    isManifest: (path) => names.has(path.slice(path.lastIndexOf("/") + 1)),
    resolve: (ctx) => resolveByDirectory(ctx, { ecosystem: def.id, ...def.files }, normalizeName),
    ...(def.registry ? { registry: def.registry } : {}),
    remediation: def.remediation,
    patchNote: PATCH_NOTE,
    installCommand: def.installCommand,
  };
}

/** Todas las versiones de `versions` marcadas como deprecadas con el mismo mensaje. */
const allDeprecated = (versions: string[], message: string) =>
  Object.fromEntries(versions.map((v) => [v, message]));

const verify = (command: string) => ({ label: "Verificar", command });

// ---------- Flutter / Dart ----------

export const pubPlugin = plugin({
  id: "Pub",
  label: "Pub (Flutter/Dart)",
  purlType: "pub",
  shortTag: " (dart)",
  versions: { ...SEMVER, bare: "exact", tilde: "npm", comma: "and" },
  normalizeName: (n) => n.toLowerCase(),
  files: {
    manifests: ["pubspec.yaml"],
    locks: ["pubspec.lock"],
    readManifest: readPubspec,
    readLock: readPubspecLock,
    noLockWarning:
      "sin pubspec.lock, las versiones exactas no se pueden garantizar (ejecuta flutter pub get)",
  },
  registry: {
    async packageInfo(name, http: Http) {
      const res = await httpJson<{
        isDiscontinued?: boolean;
        replacedBy?: string;
        versions?: { version: string; retracted?: boolean }[];
      }>(`https://pub.dev/api/packages/${encodeURIComponent(name)}`, http);
      if (!res?.versions) return null;
      const versions = res.versions.filter((v) => !v.retracted).map((v) => v.version);
      const yanked = Object.fromEntries(
        res.versions.filter((v) => v.retracted).map((v) => [v.version, "retractada"]),
      );
      const deprecated = res.isDiscontinued
        ? allDeprecated(versions, `Paquete discontinuado${res.replacedBy ? `; usa ${res.replacedBy}` : ""}`)
        : {};
      return { versions, deprecated, yanked };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: dep.direct
      ? [
          {
            label: "Actualizar (en Flutter: flutter pub add)",
            command: `dart pub add ${dep.name}:^${recommended}`,
          },
          verify(`dart pub deps | grep ${dep.name}`),
        ]
      : [
          {
            label: "Actualizar la transitiva dentro de los rangos permitidos",
            command: `dart pub upgrade ${dep.name}`,
          },
          verify(`dart pub deps | grep ${dep.name}`),
        ],
    ...(dep.direct
      ? {}
      : {
          snippet: {
            file: "pubspec.yaml",
            language: "yaml",
            content: `dependency_overrides:\n  ${dep.name}: ^${recommended}`,
            note: "Si el paquete que la trae no acepta la versión segura, fuérzala con dependency_overrides y prueba la app.",
          },
        }),
  }),
  installCommand: "dart pub get",
});

// ---------- Go ----------

/** Rutas de módulo en el proxy: las mayúsculas se escriben "!" + minúscula. */
const escapeModule = (path: string) => path.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`);

export const goPlugin = plugin({
  id: "Go",
  label: "Go",
  purlType: "golang",
  shortTag: " (go)",
  versions: { ...SEMVER, bare: "exact", tilde: "npm", comma: "and" },
  files: {
    manifests: [],
    locks: ["go.mod"],
    readLock: (text) => readGoMod(text),
    noLockWarning: "",
  },
  registry: {
    async packageInfo(name, http: Http) {
      const text = await httpText(`https://proxy.golang.org/${escapeModule(name)}/@v/list`, http);
      if (text === null) return null;
      return {
        versions: text
          .split("\n")
          .map((v) => v.trim())
          .filter(Boolean),
        deprecated: {},
        yanked: {},
      };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      {
        label: "Actualizar el módulo",
        command: `go get ${dep.name}@${recommended.startsWith("v") ? recommended : `v${recommended}`}`,
      },
      { label: "Ordenar go.mod y go.sum", command: "go mod tidy" },
      verify(`go list -m ${dep.name}`),
    ],
  }),
  installCommand: "go mod download",
});

// ---------- Rust ----------

export const cratesPlugin = plugin({
  id: "crates.io",
  label: "crates.io (Rust)",
  purlType: "cargo",
  shortTag: " (rust)",
  versions: { ...SEMVER, bare: "caret", tilde: "npm", comma: "and" },
  files: {
    manifests: ["Cargo.toml"],
    locks: ["Cargo.lock"],
    readManifest: readCargoToml,
    readLock: readCargoLock,
    noLockWarning:
      "sin Cargo.lock, las versiones exactas no se pueden garantizar (ejecuta cargo generate-lockfile)",
  },
  registry: {
    async packageInfo(name, http: Http) {
      const res = await httpJson<{ versions?: { num: string; yanked: boolean }[] }>(
        `https://crates.io/api/v1/crates/${encodeURIComponent(name)}`,
        http,
      );
      if (!res?.versions) return null;
      return {
        versions: res.versions.filter((v) => !v.yanked).map((v) => v.num),
        deprecated: {},
        yanked: Object.fromEntries(res.versions.filter((v) => v.yanked).map((v) => [v.num, ""])),
      };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: dep.direct
      ? [
          { label: "Actualizar la dependencia", command: `cargo add ${dep.name}@${recommended}` },
          verify(`cargo tree -i ${dep.name}`),
        ]
      : [
          {
            label: "Fijar la transitiva en el lockfile",
            command: `cargo update -p ${dep.name} --precise ${recommended}`,
          },
          verify(`cargo tree -i ${dep.name}`),
        ],
  }),
  installCommand: "cargo fetch",
});

// ---------- PHP ----------

export const packagistPlugin = plugin({
  id: "Packagist",
  label: "Packagist (PHP)",
  purlType: "composer",
  shortTag: " (php)",
  versions: { ...GENERIC, bare: "exact", tilde: "pessimistic", comma: "and" },
  normalizeName: (n) => n.toLowerCase(),
  files: {
    manifests: ["composer.json"],
    locks: ["composer.lock"],
    readManifest: readComposerJson,
    readLock: readComposerLock,
    noLockWarning: "sin composer.lock, las versiones exactas no se pueden garantizar",
  },
  registry: {
    async packageInfo(name, http: Http) {
      const res = await httpJson<{
        packages?: Record<string, { version: string; abandoned?: boolean | string }[]>;
      }>(`https://repo.packagist.org/p2/${name.toLowerCase()}.json`, http);
      const list = res?.packages?.[name.toLowerCase()];
      if (!list) return null;
      const versions = list.map((p) => p.version.replace(/^v(?=\d)/, ""));
      const abandoned = list[0]?.abandoned;
      const deprecated = abandoned
        ? allDeprecated(
            versions,
            `Paquete abandonado${typeof abandoned === "string" ? `; usa ${abandoned}` : ""}`,
          )
        : {};
      return { versions, deprecated, yanked: {} };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: dep.direct
      ? [
          { label: "Actualizar la dependencia", command: `composer require ${dep.name}:^${recommended}` },
          verify(`composer why ${dep.name}`),
        ]
      : [
          { label: "Actualizar la transitiva", command: `composer update ${dep.name} --with-dependencies` },
          verify(`composer why ${dep.name}`),
        ],
  }),
  installCommand: "composer install",
});

// ---------- Ruby ----------

export const rubygemsPlugin = plugin({
  id: "RubyGems",
  label: "RubyGems",
  purlType: "gem",
  shortTag: " (ruby)",
  versions: { ...GENERIC, bare: "exact", tilde: "pessimistic", comma: "and" },
  files: {
    manifests: ["Gemfile", "gems.rb"],
    locks: ["Gemfile.lock", "gems.locked"],
    readManifest: readGemfile,
    readLock: readGemfileLock,
    noLockWarning: "sin Gemfile.lock, las versiones exactas no se pueden garantizar (ejecuta bundle lock)",
  },
  registry: {
    async packageInfo(name, http: Http) {
      const res = await httpJson<{ number: string }[]>(
        `https://rubygems.org/api/v1/versions/${encodeURIComponent(name)}.json`,
        http,
      );
      if (!Array.isArray(res)) return null;
      // Las versiones retiradas (yanked) desaparecen de esta lista.
      return { versions: [...new Set(res.map((v) => v.number))], deprecated: {}, yanked: {} };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      {
        label: dep.direct ? "Actualizar la gema" : "Actualizar solo esta transitiva",
        command: dep.direct ? `bundle update ${dep.name}` : `bundle update ${dep.name} --conservative`,
      },
      verify(`bundle info ${dep.name}`),
    ],
    ...(dep.direct
      ? {
          snippet: {
            file: "Gemfile",
            language: "ruby",
            content: `gem "${dep.name}", ">= ${recommended}"`,
            note: "Sube la versión mínima en el Gemfile y luego ejecuta bundle update.",
          },
        }
      : {}),
  }),
  installCommand: "bundle install",
});

// ---------- Elixir / Erlang ----------

export const hexPlugin = plugin({
  id: "Hex",
  label: "Hex (Elixir/Erlang)",
  purlType: "hex",
  shortTag: " (hex)",
  versions: { ...SEMVER, bare: "exact", tilde: "npm", comma: "and" },
  normalizeName: (n) => n.toLowerCase(),
  files: {
    manifests: ["mix.exs"],
    locks: ["mix.lock"],
    readManifest: readMixExs,
    readLock: readMixLock,
    noLockWarning: "sin mix.lock, las versiones exactas no se pueden garantizar (ejecuta mix deps.get)",
  },
  registry: {
    async packageInfo(name, http: Http) {
      const res = await httpJson<{
        releases?: { version: string }[];
        retirements?: Record<string, { reason?: string; message?: string }>;
      }>(`https://hex.pm/api/packages/${encodeURIComponent(name)}`, http);
      if (!res?.releases) return null;
      const retired = res.retirements ?? {};
      return {
        versions: res.releases.map((r) => r.version).filter((v) => !(v in retired)),
        deprecated: {},
        yanked: Object.fromEntries(Object.entries(retired).map(([v, r]) => [v, r.message || r.reason || ""])),
      };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      { label: "Actualizar la dependencia", command: `mix deps.update ${dep.name}` },
      verify(`mix deps.tree | grep ${dep.name}`),
    ],
    snippet: {
      file: "mix.exs",
      language: "elixir",
      content: dep.direct
        ? `{:${dep.name}, "~> ${recommended}"}`
        : `{:${dep.name}, "~> ${recommended}", override: true}`,
      note: dep.direct
        ? "Sube el requisito en deps/0 y ejecuta mix deps.update."
        : "La transitiva se fuerza con override: true; prueba la aplicación después.",
    },
  }),
  installCommand: "mix deps.get",
});

// ---------- R ----------

export const cranPlugin = plugin({
  id: "CRAN",
  label: "CRAN (R)",
  purlType: "cran",
  shortTag: " (r)",
  versions: { ...GENERIC, bare: "exact", tilde: "pessimistic", comma: "and" },
  files: {
    manifests: ["DESCRIPTION"],
    locks: ["renv.lock"],
    readManifest: readDescription,
    readLock: readRenvLock,
    noLockWarning: "sin renv.lock, las versiones exactas no se pueden garantizar (ejecuta renv::snapshot())",
  },
  registry: {
    async packageInfo(name, http: Http) {
      const res = await httpJson<{ versions?: Record<string, unknown>; archived?: boolean }>(
        `https://crandb.r-pkg.org/${encodeURIComponent(name)}/all`,
        http,
      );
      if (!res?.versions) return null;
      const versions = Object.keys(res.versions);
      return {
        versions,
        deprecated: res.archived ? allDeprecated(versions, "Paquete archivado: ya no está en CRAN") : {},
        yanked: {},
      };
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      {
        label: "Instalar la versión segura",
        command: `Rscript -e 'renv::install("${dep.name}@${recommended}")'`,
      },
      { label: "Guardar en renv.lock", command: `Rscript -e 'renv::snapshot()'` },
    ],
  }),
  installCommand: `Rscript -e "renv::restore()"`,
});

// ---------- Julia ----------

export const juliaPlugin = plugin({
  id: "Julia",
  label: "Julia",
  purlType: "julia",
  shortTag: " (jl)",
  versions: { ...SEMVER, bare: "caret", tilde: "npm", comma: "or" },
  files: {
    manifests: ["Project.toml", "JuliaProject.toml"],
    locks: ["Manifest.toml", "JuliaManifest.toml"],
    readManifest: readProjectToml,
    readLock: readManifestToml,
    noLockWarning: "sin Manifest.toml, las versiones exactas no se pueden garantizar",
  },
  registry: {
    async packageInfo(name, http: Http) {
      const text = await httpText(
        `https://raw.githubusercontent.com/JuliaRegistries/General/master/${name[0]!.toUpperCase()}/${encodeURIComponent(name)}/Versions.toml`,
        http,
      );
      if (text === null) return null;
      const all = parseToml(text);
      const info: PackageInfo = { versions: [], deprecated: {}, yanked: {} };
      for (const [v, meta] of Object.entries(all)) {
        if (tomlTable(meta).yanked === true) info.yanked[v] = "";
        else info.versions.push(v);
      }
      return info;
    },
  },
  remediation: ({ dep, recommended }) => ({
    commands: [
      {
        label: "Actualizar el paquete",
        command: `julia --project -e 'using Pkg; Pkg.add(name="${dep.name}", version="${recommended}")'`,
      },
      verify(`julia --project -e 'using Pkg; Pkg.status("${dep.name}")'`),
    ],
  }),
  installCommand: `julia --project -e "using Pkg; Pkg.instantiate()"`,
});
