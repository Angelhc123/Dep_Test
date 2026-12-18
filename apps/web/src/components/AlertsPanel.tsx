import type { HealthAlert } from "@depscan/core";
import { Card } from "./ui";

const LEVEL: Record<HealthAlert["level"], { label: string; className: string; icon: string }> = {
  critical: { label: "Crítica", className: "bg-red-600 text-white", icon: "⛔" },
  high: { label: "Alta", className: "bg-orange-600 text-white", icon: "▲" },
  warning: { label: "Aviso", className: "bg-amber-500 text-black", icon: "!" },
  info: { label: "Info", className: "bg-zinc-500 text-white", icon: "i" },
};

const KIND: Record<HealthAlert["kind"], string> = {
  malware: "Paquete malicioso",
  deprecated: "Deprecado",
  yanked: "Versión retirada",
  eol: "Sin soporte",
  unmaintained: "Abandonado",
  "low-scorecard": "Scorecard bajo",
  license: "Licencia",
  "unpinned-action": "Acción sin fijar",
};

/**
 * Alertas de salud del reporte (docs/planificacion/PLAN_AMPLIACION.md §8): van aparte de los hallazgos
 * porque no son vulnerabilidades con CVE. El malware aparece aquí y en los hallazgos con el mismo ID.
 */
export function AlertsPanel({ alerts }: { alerts: HealthAlert[] }) {
  if (!alerts.length) return null;
  return (
    <Card>
      <h2 className="font-semibold">Alertas de salud ({alerts.length})</h2>
      <p className="mb-3 text-xs text-zinc-500">
        No son vulnerabilidades con CVE (salvo el malware): paquetes maliciosos, deprecados o retirados del
        registro, componentes sin soporte, repositorios abandonados y licencias que conviene revisar (no es
        asesoría legal). No cuentan en las fallas por severidad.
      </p>
      <ul className="space-y-2">
        {alerts.map((a, i) => {
          const level = LEVEL[a.level];
          return (
            <li
              key={`${a.kind}-${a.dependency?.name ?? a.product?.name}-${i}`}
              className="flex items-start gap-2 text-sm"
            >
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold ${level.className}`}
                title={`Nivel: ${level.label}`}
              >
                <span aria-hidden>{level.icon}</span> {level.label}
              </span>
              <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-xs dark:bg-zinc-800">
                {KIND[a.kind]}
              </span>
              <span className="min-w-0">
                {a.message}
                {a.id &&
                  (a.url ? (
                    <a
                      className="ml-1 font-mono text-xs underline"
                      href={a.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {a.id}
                    </a>
                  ) : (
                    <span className="ml-1 font-mono text-xs">{a.id}</span>
                  ))}
                {!a.id && a.url && (
                  <a className="ml-1 text-xs underline" href={a.url} target="_blank" rel="noreferrer">
                    más información
                  </a>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
