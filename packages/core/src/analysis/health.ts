import type { Dependency, Finding, HealthAlert } from "../domain/types.js";
import type { PackageInfo } from "../sources/ports.js";

/**
 * Alertas de salud (docs/planificacion/PLAN_AMPLIACION.md §8): problemas que no son una vulnerabilidad
 * con CVE pero conviene revisar. Cada alerta tiene una sola fuente y un solo papel:
 * - malware: OSV (avisos MAL-); también es hallazgo, con el mismo ID, pero no cuenta en bySeverity;
 * - deprecated / yanked: el registro del ecosistema, sobre la versión instalada.
 */

const ref = (d: Dependency): NonNullable<HealthAlert["dependency"]> => ({
  name: d.name,
  ecosystem: d.ecosystem,
  version: d.resolved,
  direct: d.direct,
});

/** Una alerta crítica por paquete malicioso, con el mismo ID que su hallazgo. */
export function malwareAlerts(findings: Finding[]): HealthAlert[] {
  return findings.flatMap((f) =>
    f.vulnerabilities
      .filter((v) => v.malicious)
      .map((v): HealthAlert => ({
        kind: "malware",
        level: "critical",
        dependency: ref(f.dependency),
        id: v.id,
        message: `${f.dependency.name}@${f.dependency.resolved} es un paquete malicioso: elimínalo y revisa los equipos donde se instaló.`,
        source: "osv",
        url: `https://osv.dev/vulnerability/${v.id}`,
      })),
  );
}

/** Alertas del registro sobre la versión instalada: deprecada por su autor o retirada (yanked). */
export function registryAlerts(dep: Dependency, info: PackageInfo | null): HealthAlert[] {
  const v = dep.resolved;
  if (!info || !v) return [];
  const source = `registry:${dep.ecosystem}`;
  const out: HealthAlert[] = [];
  const reason = info.yanked[v];
  if (reason !== undefined) {
    out.push({
      kind: "yanked",
      level: "high",
      dependency: ref(dep),
      message: `La versión ${v} de ${dep.name} fue retirada del registro${reason ? `: "${reason}"` : ""}. Cambia a otra versión publicada.`,
      source,
    });
  }
  const deprecated = info.deprecated[v];
  if (deprecated) {
    out.push({
      kind: "deprecated",
      level: "warning",
      dependency: ref(dep),
      message: `${dep.name}@${v} está deprecado por su autor: "${deprecated}"`,
      source,
    });
  }
  return out;
}

const LEVEL_RANK = { critical: 0, high: 1, warning: 2, info: 3 } as const;

/** Orden estable: nivel, directas primero, nombre. */
export function sortAlerts(alerts: HealthAlert[]): HealthAlert[] {
  return [...alerts].sort(
    (a, b) =>
      LEVEL_RANK[a.level] - LEVEL_RANK[b.level] ||
      Number(b.dependency?.direct ?? false) - Number(a.dependency?.direct ?? false) ||
      (a.dependency?.name ?? a.product?.name ?? "").localeCompare(
        b.dependency?.name ?? b.product?.name ?? "",
      ),
  );
}
