import { flatPackages, missingWarning, type Declared, type LockResult } from "../../ecosystems/common.js";

/**
 * C/C++ (ConanCenter): conanfile.txt, conanfile.py y conan.lock (formatos 1 y 2). Las
 * referencias son "nombre/versión[@usuario/canal][#revisión]"; los rangos se escriben
 * "nombre/[>=1.2 <2]". Solo se cubre lo gestionado con Conan: el código copiado al repo no.
 */
export function parseConanRef(ref: string): { name: string; version: string } | null {
  const m = /^\s*([\w.+-]+)\/(\[[^\]]*\]|[^@#\s]+)/.exec(ref);
  return m ? { name: m[1]!, version: m[2]! } : null;
}

const toRange = (v: string) => (v.startsWith("[") ? v.slice(1, -1).trim() : v);

export function readConanfileTxt(text: string): Declared[] {
  const out: Declared[] = [];
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const s = /^\[(\w+)\]$/.exec(line);
    if (s) {
      section = s[1]!;
      continue;
    }
    if (!line || !["requires", "tool_requires", "build_requires", "test_requires"].includes(section))
      continue;
    const ref = parseConanRef(line);
    if (ref) out.push({ name: ref.name, range: toRange(ref.version), dev: section !== "requires" });
  }
  return out;
}

export function readConanfilePy(text: string): Declared[] {
  const out: Declared[] = [];
  const add = (ref: string, dev: boolean) => {
    const r = parseConanRef(ref);
    if (r) out.push({ name: r.name, range: toRange(r.version), dev });
  };
  // requires = "a/1.0" o requires = ("a/1.0", "b/2.0")
  for (const m of text.matchAll(
    /^\s*(requires|tool_requires|build_requires|test_requires)\s*=\s*(\([^)]*\)|\[[^\]]*\]|"[^"]*"|'[^']*')/gm,
  ))
    for (const r of m[2]!.matchAll(/["']([^"']+)["']/g)) add(r[1]!, m[1] !== "requires");
  // self.requires("a/1.0") dentro de requirements()
  for (const m of text.matchAll(
    /self\.(requires|tool_requires|build_requires|test_requires)\(\s*["']([^"']+)["']/g,
  ))
    add(m[2]!, m[1] !== "requires");
  return out;
}

export function readConanLock(text: string, declared: Declared[]): LockResult {
  const doc = JSON.parse(text) as {
    requires?: string[];
    build_requires?: string[];
    graph_lock?: { nodes?: Record<string, { ref?: string; context?: string }> };
  };
  const list: { name: string; version: string; dev: boolean }[] = [];
  const add = (ref: string | undefined, dev: boolean) => {
    const r = ref ? parseConanRef(ref) : null;
    if (r && !r.version.startsWith("[")) list.push({ ...r, dev });
  };
  for (const r of doc.requires ?? []) add(r, false); // formato 2 (Conan 2)
  for (const r of doc.build_requires ?? []) add(r, true);
  for (const n of Object.values(doc.graph_lock?.nodes ?? {})) add(n.ref, n.context === "build"); // formato 1
  return {
    packages: flatPackages(list, declared, (n) => n),
    warnings: missingWarning(declared, (n) => list.some((p) => p.name === n)),
  };
}
