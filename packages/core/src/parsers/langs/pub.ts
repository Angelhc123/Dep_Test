import { flatPackages, missingWarning, type Declared, type LockResult } from "../../ecosystems/common.js";
import { parseYaml, yamlMap, yamlString } from "../formats/yaml.js";

/**
 * Flutter / Dart (Pub): pubspec.yaml (manifiesto) y pubspec.lock (versiones exactas).
 * pubspec.lock no guarda el grafo, pero sí si cada paquete es "direct main", "direct dev"
 * o "transitive". Los paquetes del SDK (flutter, flutter_test), git y path no están en pub.dev.
 */
export function readPubspec(text: string): Declared[] {
  const doc = yamlMap(parseYaml(text));
  const out: Declared[] = [];
  for (const [field, dev] of [
    ["dependencies", false],
    ["dev_dependencies", true],
  ] as const) {
    for (const [name, v] of Object.entries(yamlMap(doc[field]))) {
      const spec = yamlMap(v);
      if (spec.sdk !== undefined) continue; // flutter, flutter_test…
      const local =
        spec.git !== undefined ? "repositorio git" : spec.path !== undefined ? "ruta local" : undefined;
      const range = yamlString(v) ?? yamlString(spec.version) ?? "";
      out.push({ name, range: range === "any" ? "" : range, dev, ...(local ? { nonRegistry: local } : {}) });
    }
  }
  return out;
}

export function readPubspecLock(text: string, declared: Declared[]): LockResult {
  const packages = yamlMap(yamlMap(parseYaml(text)).packages);
  const list: { name: string; version: string; dev: boolean; direct: boolean }[] = [];
  for (const [name, v] of Object.entries(packages)) {
    const p = yamlMap(v);
    const version = yamlString(p.version);
    if (!version || yamlString(p.source) !== "hosted") continue;
    const kind = yamlString(p.dependency) ?? "transitive";
    list.push({ name, version, direct: kind.startsWith("direct"), dev: kind === "direct dev" });
  }
  return {
    packages: flatPackages(list, declared, (n) => n.toLowerCase()),
    warnings: missingWarning(declared, (n) => n in packages),
  };
}
