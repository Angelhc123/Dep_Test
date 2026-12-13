/**
 * Recorrido común de un lockfile como grafo: a partir de las dependencias directas, sigue
 * las aristas (paquete → dependencias con su rango) para saber qué es directa o transitiva,
 * qué solo se usa en desarrollo, la cadena más corta desde la raíz y quién pide cada transitiva.
 * Lo usan yarn.lock, pnpm-lock.yaml, bun.lock, poetry.lock, uv.lock, pdm.lock…
 */
export interface GraphNode {
  name: string;
  version: string;
  /** Dependencias: nombre → rango pedido. */
  deps: Record<string, string>;
}

export interface GraphRoot {
  name: string;
  range: string;
  dev: boolean;
}

export interface GraphPackage {
  name: string;
  version: string;
  direct: boolean;
  dev: boolean;
  path: string[];
  requiredBy?: { name: string; range: string };
}

/**
 * @param roots dependencias directas declaradas
 * @param nodes nodos del lockfile (clave interna → nodo)
 * @param find  nodo que satisface "nombre + rango" (desde la raíz o desde un padre)
 */
export function walkGraph(
  roots: GraphRoot[],
  nodes: Map<string, GraphNode>,
  find: (name: string, range: string, from?: string) => string | undefined,
): { packages: GraphPackage[]; unreachable: number } {
  interface Visit {
    key: string;
    dev: boolean;
    path: string[];
    requiredBy?: GraphPackage["requiredBy"];
  }
  const best = new Map<string, Visit>();
  const queue: Visit[] = [];
  const push = (v: Visit) => {
    const prev = best.get(v.key);
    // Producción gana a desarrollo; a igualdad, la cadena más corta (BFS).
    if (prev && (prev.dev === false || v.dev === true)) return;
    best.set(v.key, v);
    queue.push(v);
  };
  for (const r of roots) {
    const key = find(r.name, r.range);
    if (key) push({ key, dev: r.dev, path: [r.name] });
  }
  for (let i = 0; i < queue.length; i++) {
    const v = queue[i]!;
    if (best.get(v.key) !== v) continue; // superado por un camino mejor
    const node = nodes.get(v.key)!;
    for (const [name, range] of Object.entries(node.deps)) {
      const key = find(name, range, v.key);
      if (!key) continue;
      push({ key, dev: v.dev, path: [...v.path, name], requiredBy: { name: node.name, range } });
    }
  }
  const directKeys = new Set(roots.map((r) => find(r.name, r.range)).filter(Boolean));
  const packages = [...best.entries()].map(([key, v]) => {
    const n = nodes.get(key)!;
    const direct = directKeys.has(key) && v.path.length === 1;
    return {
      name: n.name,
      version: n.version,
      direct,
      dev: v.dev,
      path: v.path,
      ...(!direct && v.requiredBy ? { requiredBy: v.requiredBy } : {}),
    };
  });
  return { packages, unreachable: nodes.size - best.size };
}
