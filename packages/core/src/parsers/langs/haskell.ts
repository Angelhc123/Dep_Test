import { flatPackages, missingWarning, type Declared, type LockResult } from "../../ecosystems/common.js";
import { parseYaml, yamlMap, yamlString } from "../formats/yaml.js";

/**
 * Haskell (Hackage): *.cabal (build-depends), cabal.project.freeze / cabal.freeze y
 * stack.yaml.lock. Los paquetes internos del compilador no están en Hackage.
 */
const COMPILER = new Set(["base", "ghc-prim", "ghc-bignum", "integer-gmp", "rts", "ghc"]);

/** Campos "build-depends" de cada sección; las de test-suite y benchmark son de desarrollo. */
export function readCabal(text: string): Declared[] {
  const out = new Map<string, Declared>();
  let dev = false;
  let collecting = false;
  let buffer = "";
  const flush = () => {
    for (const item of buffer.split(",")) {
      const m = /^\s*([A-Za-z][\w-]*)\s*(.*?)\s*$/.exec(item.replace(/--.*$/, ""));
      if (!m || COMPILER.has(m[1]!)) continue;
      const prev = out.get(m[1]!);
      if (!prev || (prev.dev && !dev)) out.set(m[1]!, { name: m[1]!, range: m[2]!, dev });
    }
    buffer = "";
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/--.*$/, "");
    if (/^\S/.test(line)) {
      if (collecting) flush();
      collecting = false;
      dev = /^(test-suite|benchmark)\b/i.test(line);
      continue;
    }
    const field = /^\s+([\w-]+)\s*:(.*)$/.exec(line);
    if (field) {
      if (collecting) flush();
      collecting = field[1]!.toLowerCase() === "build-depends";
      if (collecting) buffer = field[2]!;
    } else if (collecting) buffer += " " + line.trim();
  }
  if (collecting) flush();
  return [...out.values()];
}

export function readCabalFreeze(text: string, declared: Declared[]): LockResult {
  const list: { name: string; version: string }[] = [];
  for (const m of text.matchAll(/(?:any\.)?([A-Za-z][\w-]*)\s*==\s*(\d[\d.]*)/g))
    if (!COMPILER.has(m[1]!)) list.push({ name: m[1]!, version: m[2]! });
  return {
    packages: flatPackages(list, declared, (n) => n),
    warnings: missingWarning(declared, (n) => list.some((p) => p.name === n)),
  };
}

/** stack.yaml.lock: solo las extra-deps (las del snapshot del resolver no aparecen). */
export function readStackLock(text: string, declared: Declared[]): LockResult {
  const doc = yamlMap(parseYaml(text));
  const list: { name: string; version: string }[] = [];
  for (const item of Array.isArray(doc.packages) ? doc.packages : []) {
    const hackage =
      yamlString(yamlMap(yamlMap(item).completed).hackage) ??
      yamlString(yamlMap(yamlMap(item).original).hackage);
    const m = hackage ? /^(.+)-(\d[\d.]*)(?:@.*)?$/.exec(hackage) : null;
    if (m) list.push({ name: m[1]!, version: m[2]! });
  }
  return {
    packages: flatPackages(list, declared, (n) => n),
    warnings: [
      "las dependencias del snapshot de Stackage (resolver) no figuran en stack.yaml.lock y no se analizan",
    ],
  };
}
