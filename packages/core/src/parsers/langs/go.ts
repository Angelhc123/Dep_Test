import type { LockResult } from "../../ecosystems/common.js";

/**
 * Go: go.mod. Desde Go 1.17 lista TODAS las dependencias del build (las indirectas con
 * "// indirect"), con la versión elegida por MVS: equivale a un lockfile. Se aplican las
 * directivas replace (a otro módulo o versión); las que apuntan a una carpeta local no
 * están en el proxy y se omiten.
 */
export interface GoModule {
  path: string;
  version: string;
  indirect: boolean;
}

export function parseGoMod(text: string): { module?: string; requires: GoModule[]; localReplaced: string[] } {
  const requires: GoModule[] = [];
  const replaces = new Map<string, { path: string; version?: string }>();
  let module: string | undefined;
  let block: string | null = null;
  const handle = (directive: string, rest: string) => {
    const comment = rest.indexOf("//");
    const indirect = comment !== -1 && /\bindirect\b/.test(rest.slice(comment));
    const body = (comment === -1 ? rest : rest.slice(0, comment)).trim();
    if (!body) return;
    const parts = body.split(/\s+/).map((p) => p.replace(/^"(.*)"$/, "$1"));
    if (directive === "module") module = parts[0];
    else if (directive === "require" && parts.length >= 2)
      requires.push({ path: parts[0]!, version: parts[1]!, indirect });
    else if (directive === "replace") {
      const arrow = parts.indexOf("=>");
      if (arrow < 1) return;
      const from = parts[0]!;
      const to = parts.slice(arrow + 1);
      replaces.set(from, { path: to[0]!, version: to[1] });
    }
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) continue;
    if (block) {
      if (line === ")") block = null;
      else handle(block, line);
      continue;
    }
    const m = /^(module|require|replace|exclude|retract|go|toolchain|godebug)\s*(.*)$/.exec(line);
    if (!m) continue;
    if (m[2] === "(") block = m[1]!;
    else handle(m[1]!, m[2]!);
  }
  const localReplaced: string[] = [];
  const resolved = requires.flatMap((r) => {
    const rep = replaces.get(r.path);
    if (!rep) return [r];
    if (!rep.version) {
      localReplaced.push(r.path); // reemplazo por carpeta local
      return [];
    }
    return [{ ...r, path: rep.path, version: rep.version }];
  });
  return { module, requires: resolved, localReplaced };
}

export function readGoMod(text: string): LockResult {
  const { requires, localReplaced } = parseGoMod(text);
  const warnings = localReplaced.length
    ? [
        `${localReplaced.length} módulo(s) reemplazados por una carpeta local no se analizan: ${localReplaced.slice(0, 5).join(", ")}`,
      ]
    : [];
  return {
    packages: requires.map((r) => ({
      name: r.path,
      version: r.version,
      direct: !r.indirect,
      dev: false,
      path: [r.path],
    })),
    warnings,
  };
}
