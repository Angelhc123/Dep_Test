import type { Ecosystem } from "../domain/types.js";
import {
  cranPlugin,
  cratesPlugin,
  goPlugin,
  hexPlugin,
  juliaPlugin,
  packagistPlugin,
  pubPlugin,
  rubygemsPlugin,
} from "./langs.js";
import { actionsPlugin } from "./actions.js";
import { mavenPlugin, nugetPlugin } from "./jvm.js";
import { biocPlugin, cocoapodsPlugin, conanPlugin, hackagePlugin, swiftPlugin } from "./more.js";
import { npmPlugin } from "./npm.js";
import { pypiPlugin } from "./pypi.js";
import type { EcosystemPlugin } from "./types.js";

export type * from "./types.js";

/**
 * Registro de ecosistemas. El tipo `Record<Ecosystem, …>` obliga a registrar un plugin
 * por cada valor de `Ecosystem`: si se agrega uno sin plugin, no compila.
 */
const PLUGINS: Record<Ecosystem, EcosystemPlugin> = {
  npm: npmPlugin,
  PyPI: pypiPlugin,
  Pub: pubPlugin,
  Go: goPlugin,
  "crates.io": cratesPlugin,
  Packagist: packagistPlugin,
  RubyGems: rubygemsPlugin,
  Hex: hexPlugin,
  CRAN: cranPlugin,
  Julia: juliaPlugin,
  Maven: mavenPlugin,
  NuGet: nugetPlugin,
  SwiftURL: swiftPlugin,
  CocoaPods: cocoapodsPlugin,
  Hackage: hackagePlugin,
  ConanCenter: conanPlugin,
  Bioconductor: biocPlugin,
  "GitHub Actions": actionsPlugin,
};

export function ecosystemPlugin(ecosystem: Ecosystem): EcosystemPlugin {
  const p = PLUGINS[ecosystem];
  if (!p) throw new Error(`Ecosistema no soportado: ${String(ecosystem)}`);
  return p;
}

/** Plugins en el orden en que se resuelven (determinista). */
export function ecosystemPlugins(): EcosystemPlugin[] {
  return Object.values(PLUGINS);
}

/** Busca un plugin por el nombre de ecosistema de OSV. */
export function pluginByOsvName(osvName: string): EcosystemPlugin | undefined {
  return ecosystemPlugins().find((p) => p.osvName === osvName);
}
