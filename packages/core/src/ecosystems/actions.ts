import type { Dependency } from "../domain/types.js";
import { compareSemverLike, dialectScheme, isSemverLike, isStableSemverLike } from "../versions/dialects.js";
import type { OsvAffected } from "../sources/ports.js";
import type { EcosystemPlugin } from "./types.js";

/**
 * GitHub Actions (Fase 8): las acciones que usan los workflows (`uses: dueño/repo@ref`).
 * OSV tiene sus avisos (ecosistema "GitHub Actions"), pero su consulta por versión no evalúa
 * rangos en este ecosistema (comprobado: tj-actions/changed-files 45.0.0 devuelve vacío pese a
 * GHSA-mrrh-fwg8-r2c3). Por eso se descarga la lista de avisos del paquete y los rangos se
 * evalúan aquí (discovery: "osv-package").
 */

const WORKFLOW = /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/;
const ACTION = /(^|\/)action\.ya?ml$/;
const SHA = /^[0-9a-f]{40}$/i;
const TAG = /^v?\d+(\.\d+){0,2}$/;

export const isActionsFile = (path: string): boolean => WORKFLOW.test(path) || ACTION.test(path);

export interface ActionRef {
  /** "dueño/repo" (sin la subruta de la acción). */
  name: string;
  ref: string;
  /** Versión anotada en un comentario tras el SHA (`@<sha> # v4.1.1`), si la hay. */
  comment?: string;
  line: number;
}

/** `uses:` de un workflow o de una acción compuesta. Omite acciones locales y `docker://`. */
export function readActionRefs(text: string): ActionRef[] {
  const out: ActionRef[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const m = /^\s*(?:-\s+)?uses:\s*["']?([^"'\s#]+)["']?\s*(?:#\s*(\S+))?/.exec(raw);
    if (!m) return;
    const uses = m[1]!;
    if (uses.startsWith("./") || uses.startsWith("docker://")) return;
    const a = /^([\w.-]+\/[\w.-]+)(?:\/[^@]*)?@(.+)$/.exec(uses);
    if (!a) return;
    out.push({ name: a[1]!, ref: a[2]!, ...(m[2] ? { comment: m[2] } : {}), line: i + 1 });
  });
  return out;
}

/** Versión comparable de una referencia, o null si es una rama o un SHA sin anotar. */
export function actionVersion(r: Pick<ActionRef, "ref" | "comment">): string | null {
  if (SHA.test(r.ref)) return r.comment && TAG.test(r.comment) ? r.comment.replace(/^v/, "") : null;
  return TAG.test(r.ref) ? r.ref.replace(/^v/, "") : null;
}

/** Tipo de referencia, para el aviso de acciones sin fijar. */
export function refKind(ref: string): "sha" | "tag" | "branch" {
  return SHA.test(ref) ? "sha" : TAG.test(ref) ? "tag" : "branch";
}

/**
 * Una etiqueta flotante ("v4", "v4.1") apunta a la última versión de esa línea: se evalúa en
 * su extremo superior para no dar por vulnerable una línea que ya recibió la corrección.
 */
export function probeVersion(version: string): string {
  const parts = version.split(".").length;
  return parts >= 3 ? version : `${version}${".999999".repeat(3 - parts)}`;
}

/**
 * Los avisos de GitHub para acciones publican las líneas antiguas sin corrección como un rango
 * abierto ("introduced 2.26.11" sin "fixed"), que según la regla de OSV abarcaría también la
 * línea 3. Cada rango abierto se cierra donde empieza el siguiente rango del mismo aviso
 * (p. ej. GHSA-vqf5-2xx6-9wfm: 2.26.11+ y 3.26.11–3.28.3 → 2.26.11–3.26.11 y 3.26.11–3.28.3).
 */
export function boundOpenRanges(entries: OsvAffected[]): OsvAffected[] {
  const starts = entries
    .flatMap((a) => a.ranges ?? [])
    .flatMap((r) => r.events.map((e) => e.introduced))
    .filter((v): v is string => Boolean(v) && v !== "0");
  return entries.map((a) => ({
    ...a,
    ranges: (a.ranges ?? []).map((r) => {
      const intro = r.events.find((e) => e.introduced !== undefined)?.introduced;
      const closed = r.events.some((e) => e.fixed !== undefined || e.last_affected !== undefined);
      if (!intro || closed) return r;
      const next = starts
        .filter((v) => compareSemverLike(v, intro === "0" ? "0.0.0" : intro) > 0)
        .sort(compareSemverLike)[0];
      return next ? { ...r, events: [...r.events, { fixed: next }] } : r;
    }),
  }));
}

export const actionsPlugin: EcosystemPlugin = {
  id: "GitHub Actions",
  label: "GitHub Actions",
  osvName: "GitHub Actions",
  discovery: "osv-package",
  purlType: "githubactions",
  shortTag: " (gha)",
  versions: dialectScheme({
    compare: compareSemverLike,
    isValid: isSemverLike,
    isStable: isStableSemverLike,
    bare: "exact",
    tilde: "npm",
    comma: "and",
  }),
  normalizeName: (n) => n.toLowerCase(),
  isManifest: isActionsFile,
  resolve(ctx) {
    for (const path of ctx.paths.filter(isActionsFile)) {
      const refs = readActionRefs(ctx.files.get(path) ?? "");
      if (!refs.length) continue;
      ctx.out.manifests.push(path);
      const seen = new Set<string>();
      for (const r of refs) {
        const key = `${r.name.toLowerCase()}@${r.ref}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const version = actionVersion(r);
        const kind = refKind(r.ref);
        const note =
          version === null
            ? kind === "branch"
              ? `usa la rama o referencia "${r.ref}": no tiene versión comparable`
              : "fijada por SHA sin comentario de versión (# vX.Y.Z): no se puede comparar"
            : version.split(".").length < 3
              ? `etiqueta flotante: se evalúa como la última versión ${version}.x`
              : undefined;
        const dep: Dependency = {
          name: r.name,
          ecosystem: "GitHub Actions",
          declared: r.ref,
          resolved: version,
          resolution: version === null ? "unknown" : "exact-pin",
          direct: true,
          dev: false,
          path: [r.name],
          sourceFile: path,
          ...(note ? { note } : {}),
        };
        ctx.out.dependencies.push(dep);
      }
    }
  },
  remediation: ({ dep, recommended }) => ({
    commands: [],
    snippet: {
      file: dep.sourceFile,
      language: "yaml",
      content: `- uses: ${dep.name}@v${recommended}`,
      note: "Mejor aún, fíjala por SHA con la versión en un comentario: uses: dueño/repo@<sha> # vX.Y.Z (las etiquetas se pueden mover).",
    },
  }),
  patchNote:
    "Si no hay versión corregida, reemplaza la acción por otra o copia su código a una acción local revisada.",
  installCommand: "",
};
