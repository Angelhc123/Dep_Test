import type { VersionScheme } from "../ecosystems/types.js";

/**
 * Versiones y rangos de los ecosistemas de la Fase 4. Dos comparadores:
 *  - "semver" (Go, crates.io, Pub, Hex, Julia): MAYOR.MENOR.PARCHE[-pre][+build], con "v" opcional
 *    y componentes faltantes como 0; los prerelease van antes de la versión final.
 *  - "generic" (RubyGems, Packagist, CRAN): segmentos numéricos y de texto ("1.0.0.beta2",
 *    "1.2-3"); un segmento de texto marca prerelease y ordena antes que el número.
 * Y un evaluador de rangos que entiende los dialectos de cada gestor: ^, ~, ~> (pesimista),
 * comodines (1.2.*), guiones (1.0 - 2.0), uniones (||, |, "or", coma en Julia) e
 * intersecciones (coma o espacio, "and").
 */

type Token = number | string;

// ---------- semver tolerante ----------

interface SemverLike {
  release: number[];
  pre: Token[];
}

function parseSemverLike(v: string): SemverLike | null {
  const m = /^[vV]?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return null;
  return {
    release: m[1]!.split(".").map(Number),
    pre: m[2] ? m[2].split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [],
  };
}

function cmpTokens(a: Token, b: Token): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number") return -1; // en semver, numérico < texto dentro del prerelease
  if (typeof b === "number") return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareSemverLike(a: string, b: string): number {
  const x = parseSemverLike(a);
  const y = parseSemverLike(b);
  if (!x || !y) return a.localeCompare(b);
  const n = Math.max(x.release.length, y.release.length, 3);
  for (let i = 0; i < n; i++) {
    const d = (x.release[i] ?? 0) - (y.release[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (!x.pre.length || !y.pre.length) return x.pre.length ? -1 : y.pre.length ? 1 : 0;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (x.pre[i] === undefined) return -1;
    if (y.pre[i] === undefined) return 1;
    const d = cmpTokens(x.pre[i]!, y.pre[i]!);
    if (d) return Math.sign(d);
  }
  return 0;
}

// ---------- genérico (RubyGems, Composer, CRAN) ----------

function tokens(v: string): Token[] {
  const out: Token[] = [];
  const clean = v
    .trim()
    .replace(/^[vV](?=\d)/, "")
    .replace(/\+.*$/, "");
  for (const m of clean.matchAll(/\d+|[A-Za-z]+/g))
    out.push(/^\d/.test(m[0]) ? Number(m[0]) : m[0].toLowerCase());
  return out;
}

export function compareGeneric(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i];
    const q = y[i];
    if (p === undefined || q === undefined) {
      // El que sigue: un número > 0 lo hace mayor; texto (prerelease) lo hace menor.
      const rest = (p === undefined ? y : x).slice(i);
      const firstNonZero = rest.find((t) => t !== 0);
      if (firstNonZero === undefined) return 0;
      const longerIsBigger = typeof firstNonZero === "number";
      return (p === undefined) === longerIsBigger ? -1 : 1;
    }
    if (typeof p === "number" && typeof q === "number") {
      if (p !== q) return Math.sign(p - q);
    } else if (typeof p === "number")
      return 1; // 1.0 > 1.0.beta
    else if (typeof q === "number") return -1;
    else if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

// ---------- Maven (ComparableVersion) ----------

/** Orden de los calificadores de Maven; los desconocidos van después de "sp", en orden alfabético. */
const MAVEN_QUALIFIERS: Record<string, number> = {
  alpha: 1,
  a: 1,
  beta: 2,
  b: 2,
  milestone: 3,
  m: 3,
  rc: 4,
  cr: 4,
  preview: 4,
  snapshot: 5,
  "": 6,
  ga: 6,
  final: 6,
  release: 6,
  sp: 7,
};

function mavenTokens(v: string): Token[] {
  const out: Token[] = [];
  for (const m of v
    .trim()
    .toLowerCase()
    .matchAll(/\d+|[a-z]+/g))
    out.push(/^\d/.test(m[0]) ? Number(m[0]) : m[0]);
  // "1.0.0" = "1": se quitan los ceros y calificadores de versión final al final.
  while (out.length > 1 && (out.at(-1) === 0 || MAVEN_QUALIFIERS[out.at(-1) as string] === 6)) out.pop();
  return out;
}

const qualifierRank = (q: string) => MAVEN_QUALIFIERS[q] ?? 8;

export function compareMaven(a: string, b: string): number {
  const x = mavenTokens(a);
  const y = mavenTokens(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] ?? (typeof y[i] === "number" ? 0 : "");
    const q = y[i] ?? (typeof x[i] === "number" ? 0 : "");
    if (typeof p === "number" && typeof q === "number") {
      if (p !== q) return Math.sign(p - q);
    } else if (typeof p === "number")
      return 1; // 1.1 > 1-alpha
    else if (typeof q === "number") return -1;
    else {
      const d = qualifierRank(p) - qualifierRank(q);
      if (d) return Math.sign(d);
      if (p !== q) return p < q ? -1 : 1;
    }
  }
  return 0;
}

export const isMavenVersion = (v: string) => /^\d[0-9A-Za-z.+_-]*$/.test(v.trim());
export const isStableMaven = (v: string) =>
  isMavenVersion(v) && mavenTokens(v).every((t) => typeof t === "number" || qualifierRank(t) >= 6);

// ---------- rangos ----------

export interface DialectOptions {
  compare: (a: string, b: string) => number;
  isValid: (v: string) => boolean;
  isStable: (v: string) => boolean;
  /**
   * Versión sola ("1.2"): exacta (Pub, Composer, RubyGems, CRAN, Maven), como ^ (Cargo, Julia)
   * o mínima, ">= 1.2" (NuGet).
   */
  bare: "exact" | "caret" | "minimum";
  /** "~1.2": como npm (<1.3) o pesimista de Composer (<2.0). */
  tilde: "npm" | "pessimistic";
  /** La coma separa alternativas (Julia) o condiciones que deben cumplirse todas (Cargo, Ruby). */
  comma: "and" | "or";
}

/** Números iniciales de una versión ("1.2.3-beta" → [1,2,3]). */
const releaseParts = (v: string): number[] =>
  (/^[vV]?(\d+(?:\.\d+)*)/.exec(v.trim())?.[1] ?? "").split(".").filter(Boolean).map(Number);

/** Cota superior exclusiva al incrementar la parte `i` (y poner a 0 las siguientes). */
function bump(parts: number[], i: number): string {
  const out = parts.slice(0, i + 1);
  out[i] = (out[i] ?? 0) + 1;
  while (out.length < 3) out.push(0);
  return out.join(".");
}

type Check = (v: string) => boolean;

function comparator(raw: string, o: DialectOptions): Check | null {
  const s = raw.trim();
  if (!s || s === "*" || s === "x" || s === "X") return () => true;
  const m = /^(\^>=|~>|>=|<=|==|!=|\^|~|>|<|=)?\s*(.+)$/.exec(s);
  if (!m) return null;
  const op = m[1] ?? "";
  const ver = m[2]!.replace(/^[vV](?=\d)/, "");
  const ge = (lo: string) => (v: string) => o.compare(v, lo) >= 0;
  const between = (lo: string, hi: string) => (v: string) => o.compare(v, lo) >= 0 && o.compare(v, hi) < 0;

  // Comodín: 1.2.* / 1.x
  if (/[*xX]$/.test(ver) && !op) {
    const parts = ver
      .split(".")
      .filter((p) => /^\d+$/.test(p))
      .map(Number);
    if (!parts.length) return () => true;
    return between(parts.join("."), bump(parts, parts.length - 1));
  }
  if (!o.isValid(ver) && !/^\d+(\.\d+)*$/.test(ver)) return null;
  const parts = releaseParts(ver);
  const caret = () => {
    const first = parts.findIndex((p) => p !== 0);
    return between(ver, bump(parts, first === -1 ? parts.length - 1 : first));
  };
  const pessimistic = () => between(ver, bump(parts, Math.max(parts.length - 2, 0)));
  switch (op) {
    case ">=":
      return ge(ver);
    case ">":
      return (v) => o.compare(v, ver) > 0;
    case "<=":
      return (v) => o.compare(v, ver) <= 0;
    case "<":
      return (v) => o.compare(v, ver) < 0;
    case "=":
    case "==":
      return (v) => o.compare(v, ver) === 0;
    case "!=":
      return (v) => o.compare(v, ver) !== 0;
    case "^":
      return caret();
    case "~>":
      return pessimistic();
    case "^>=":
      // PVP de Haskell: ^>=1.2.3 es >=1.2.3 && <1.3 (los dos primeros números forman la versión mayor).
      return between(ver, bump(parts, Math.min(1, parts.length - 1)));
    case "~":
      return o.tilde === "pessimistic"
        ? pessimistic()
        : between(ver, bump(parts, Math.min(1, parts.length - 1)));
    default:
      return o.bare === "caret" ? caret() : o.bare === "minimum" ? ge(ver) : (v) => o.compare(v, ver) === 0;
  }
}

/** Notación de intervalos de Maven y NuGet: "[1.0,2.0)", "[1.2]", "(,1.0]", "[1,2),[3,)". */
function parseIntervals(range: string, o: DialectOptions): Check[][] | null {
  const out: Check[][] = [];
  for (const m of range.matchAll(/([[(])\s*([^,\])]*?)\s*(?:,\s*([^\])]*?)\s*)?([\])])/g)) {
    const [, open, lo, hi, close] = m;
    const single = !m[0].includes(",");
    const checks: Check[] = [];
    if (single) {
      if (!lo) return null;
      checks.push((v) => o.compare(v, lo) === 0);
    } else {
      if (lo) checks.push(open === "[" ? (v) => o.compare(v, lo) >= 0 : (v) => o.compare(v, lo) > 0);
      if (hi) checks.push(close === "]" ? (v) => o.compare(v, hi) <= 0 : (v) => o.compare(v, hi) < 0);
    }
    out.push(checks);
  }
  return out.length ? out : null;
}

/** Interpreta un rango en una lista de alternativas, cada una con condiciones a cumplir. */
export function parseDialectRange(range: string, o: DialectOptions): Check[][] | null {
  if (/^\s*[[(]/.test(range)) return parseIntervals(range, o);
  const norm = range
    .trim()
    .replace(/\s+or\s+/gi, "||")
    .replace(/\s+and\s+/gi, ",")
    .replace(/\s*&&\s*/g, ",")
    .replace(/(\^>=|~>|>=|<=|==|!=|\^|~|>|<|=)\s+/g, "$1");
  if (!norm) return [[() => true]];
  const alternatives = norm.split(o.comma === "or" ? /\s*(?:\|\|?|,)\s*/ : /\s*\|\|?\s*/);
  const out: Check[][] = [];
  for (const alt of alternatives) {
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(alt);
    if (hyphen) {
      const lo = hyphen[1]!;
      const hi = hyphen[2]!;
      out.push([(v) => o.compare(v, lo) >= 0, (v) => o.compare(v, hi) <= 0]);
      continue;
    }
    const checks: Check[] = [];
    for (const part of alt.split(o.comma === "and" ? /\s*,\s*|\s+/ : /\s+/)) {
      if (!part) continue;
      const c = comparator(part, o);
      if (!c) return null;
      checks.push(c);
    }
    out.push(checks);
  }
  return out;
}

/** Construye el VersionScheme de un ecosistema a partir de su dialecto. */
export function dialectScheme(o: DialectOptions): VersionScheme {
  const satisfies = (version: string, range: string) => {
    if (!o.isValid(version)) return false;
    const alts = parseDialectRange(range, o);
    if (!alts) return false;
    // Como npm: un prerelease solo entra si el rango menciona uno.
    if (!o.isStable(version) && !/\d-[0-9A-Za-z]|\d\.?[A-Za-z]/.test(range)) return false;
    return alts.some((checks) => checks.every((c) => c(version)));
  };
  return {
    isValid: o.isValid,
    compare: o.compare,
    satisfies,
    maxSatisfying: (versions, range) =>
      versions
        .filter((v) => satisfies(v, range))
        .sort(o.compare)
        .at(-1) ?? null,
    exact: (range) => {
      const single = /^\s*\[\s*([^,\]]+?)\s*\]\s*$/.exec(range); // [1.2.3]
      if (single) return o.isValid(single[1]!) ? single[1]! : null;
      const s = range.trim().replace(/^(==|=)\s*/, "");
      const explicit = /^(==|=)/.test(range.trim());
      if (!o.isValid(s)) return null;
      return explicit || o.bare === "exact" ? s.replace(/^[vV](?=\d)/, "") : null;
    },
    major: (v) => releaseParts(v)[0] ?? null,
    isStable: o.isStable,
    anyRange: "*",
  };
}

export const isSemverLike = (v: string) => parseSemverLike(v) !== null;
export const isStableSemverLike = (v: string) => parseSemverLike(v)?.pre.length === 0;
export const isGenericVersion = (v: string) => /^[vV]?\d+([.\-_+]?[0-9A-Za-z]+)*$/.test(v.trim());
export const isStableGeneric = (v: string) =>
  isGenericVersion(v) && tokens(v).every((t) => typeof t === "number");
