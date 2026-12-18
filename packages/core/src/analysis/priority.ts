import type { Priority, Risk, Vulnerability } from "../domain/types.js";

/**
 * Modelo de prioridad (docs/planificacion/PLAN_AMPLIACION.md §9, ADR-013). Orden fijo:
 *
 * | P0 | Paquete malicioso (MAL-)                                   | rojo     |
 * | P1 | En CISA KEV (explotada activamente)                        | rojo     |
 * | P2 | Crítica/alta y (exploit público o EPSS ≥ umbral)           | rojo     |
 * | P3 | Crítica/alta                                               | rojo     |
 * | P4 | Media y (exploit público o EPSS ≥ umbral)                  | rojo     |
 * | P5 | Media o desconocida                                        | amarillo |
 * | P6 | Baja                                                       | verde    |
 *
 * Sin datos de KEV, EPSS ni exploits (fuentes desactivadas o caídas), P2 cae en P3 y P4 en P5:
 * el semáforo es idéntico al de antes (rojo para crítica/alta, amarillo para media/desconocida).
 */

/** Umbral de EPSS (probabilidad de explotación en 30 días) a partir del cual se considera explotable. */
export const DEFAULT_EPSS_THRESHOLD = 0.1;

export const PRIORITY_LABEL: Record<Priority, string> = {
  P0: "Malware: eliminar",
  P1: "Explotada activamente",
  P2: "Alta y explotable",
  P3: "Alta",
  P4: "Media pero explotable",
  P5: "Media",
  P6: "Baja",
};

export function priorityOf(v: Vulnerability, epssThreshold = DEFAULT_EPSS_THRESHOLD): Priority {
  if (v.malicious) return "P0";
  if (v.kev) return "P1";
  const exploitable = (v.exploits?.length ?? 0) > 0 || (v.epss?.score ?? 0) >= epssThreshold;
  if (v.severity === "critical" || v.severity === "high") return exploitable ? "P2" : "P3";
  if (v.severity === "medium") return exploitable ? "P4" : "P5";
  if (v.severity === "unknown") return "P5";
  return "P6";
}

/** 0 = P0 (más urgente) … 6 = P6. */
export const priorityRank = (p: Priority) => Number(p.slice(1));

export function riskOfPriority(p: Priority): Risk {
  const n = priorityRank(p);
  return n <= 4 ? "red" : n === 5 ? "yellow" : "green";
}

/** La más urgente de una lista (P6 si está vacía). */
export function worstPriority(ps: Priority[]): Priority {
  return ps.reduce<Priority>((acc, p) => (priorityRank(p) < priorityRank(acc) ? p : acc), "P6");
}
