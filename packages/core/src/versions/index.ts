import type { Ecosystem } from "../domain/types.js";
import { ecosystemPlugin } from "../ecosystems/index.js";

export * from "./semver.js";
export * from "./pep440.js";

/** Fachada por ecosistema: delega en el plugin de cada uno (ecosystems/). */
const scheme = (ecosystem: Ecosystem) => ecosystemPlugin(ecosystem).versions;

export function isValidVersion(ecosystem: Ecosystem, v: string): boolean {
  return scheme(ecosystem).isValid(v);
}

export function compareVersions(ecosystem: Ecosystem, a: string, b: string): number {
  return scheme(ecosystem).compare(a, b);
}

export function satisfies(ecosystem: Ecosystem, version: string, range: string): boolean {
  return scheme(ecosystem).satisfies(version, range);
}

export function maxSatisfying(ecosystem: Ecosystem, versions: string[], range: string): string | null {
  return scheme(ecosystem).maxSatisfying(versions, range);
}

export function exactVersion(ecosystem: Ecosystem, range: string): string | null {
  return scheme(ecosystem).exact(range);
}

/** Primer componente "mayor" de la versión (semver major o primer número del release PEP 440). */
export function majorOf(ecosystem: Ecosystem, v: string): number | null {
  return scheme(ecosystem).major(v);
}

/** Versión estable (sin prerelease). */
export function isStableVersion(ecosystem: Ecosystem, v: string): boolean {
  return scheme(ecosystem).isStable(v);
}
