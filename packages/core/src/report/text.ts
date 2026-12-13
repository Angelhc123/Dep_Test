import type { ScanReport, Severity } from "../domain/types.js";
import { ecosystemPlugin } from "../ecosystems/index.js";

const COLORS = {
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  green: "\x1b[32m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  reset: "\x1b[0m",
};

const SEV_COLOR: Record<Severity, string> = {
  critical: COLORS.red + COLORS.bold,
  high: COLORS.red,
  medium: COLORS.yellow,
  low: COLORS.green,
  unknown: COLORS.dim,
};

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n - 1) + "…" : s + " ".repeat(n - s.length);
}

/** Reporte de texto para la terminal (con colores ANSI opcionales). */
export function renderText(r: ScanReport, color = true): string {
  const c = (code: string, s: string) => (color ? `${code}${s}${COLORS.reset}` : s);
  const s = r.summary;
  const lines: string[] = [];
  const riskText = { red: "RIESGO ALTO", yellow: "RIESGO MEDIO", green: "SIN RIESGO RELEVANTE" }[s.risk];
  lines.push(c(COLORS.bold, `depscan ${r.scannerVersion} · ${r.target.name}`));
  lines.push(`Semáforo: ${c(COLORS[s.risk], `● ${riskText}`)}`);
  lines.push(
    `Dependencias: ${s.dependencies} (${s.direct} directas, ${s.transitive} transitivas, ${s.unresolved} sin versión) · Vulnerables: ${s.vulnerableDependencies}`,
  );
  lines.push(
    `Fallas únicas: ${(["critical", "high", "medium", "low", "unknown"] as Severity[])
      .map((k) => c(SEV_COLOR[k], `${k} ${s.bySeverity[k]}`))
      .join(" · ")}`,
  );
  if (s.malware) lines.push(c(COLORS.red + COLORS.bold, `Paquetes maliciosos: ${s.malware}`));
  lines.push("");

  if (r.findings.length) {
    lines.push(
      c(
        COLORS.bold,
        `${pad("SEVERIDAD", 10)} ${pad("PAQUETE", 32)} ${pad("VERSIÓN", 14)} ${pad("TIPO", 11)} ${pad("RECOMENDADA", 18)} IDS`,
      ),
    );
    for (const f of r.findings) {
      const d = f.dependency;
      const rec = f.remediation?.recommended ?? f.minSafeVersion;
      const breaking = f.remediation
        ? f.remediation.options.find((o) => o.version === rec)?.breaking
        : f.majorBump;
      const fix = rec ? `${rec}${breaking ? " (mayor)" : ""}` : "sin corrección";
      lines.push(
        [
          c(SEV_COLOR[f.maxSeverity], pad(f.maxSeverity, 10)),
          pad(`${d.name}${ecosystemPlugin(d.ecosystem).shortTag}`, 32),
          pad(d.resolved ?? "?", 14),
          pad(d.direct ? "directa" : "transitiva", 11),
          pad(fix, 18),
          f.vulnerabilities.map((v) => v.id).join(", "),
        ].join(" "),
      );
    }
  } else {
    lines.push(c(COLORS.green, "No se encontraron vulnerabilidades conocidas."));
  }

  if (r.alerts?.length) {
    lines.push("", c(COLORS.bold, `Alertas de salud (${r.alerts.length}):`));
    const LEVEL = { critical: "CRÍTICA", high: "ALTA", warning: "AVISO", info: "INFO" } as const;
    const LEVEL_COLOR = {
      critical: COLORS.red + COLORS.bold,
      high: COLORS.red,
      warning: COLORS.yellow,
      info: COLORS.dim,
    };
    for (const a of r.alerts) {
      lines.push(
        `  ${c(LEVEL_COLOR[a.level], pad(LEVEL[a.level], 8))} ${a.message}${a.id ? ` [${a.id}]` : ""}`,
      );
    }
  }

  if (r.suppressed?.length) {
    lines.push("", c(COLORS.bold, `Suprimidas por VEX (${r.suppressed.length}):`));
    for (const v of r.suppressed)
      lines.push(
        `  ${v.id} en ${v.dependency.name} ${v.dependency.version}: ${v.status === "fixed" ? "corregida" : "no afecta"}${
          v.justification ? ` (${v.justification})` : ""
        } · ${v.source}`,
      );
  }

  if (r.warnings.length) {
    lines.push("", c(COLORS.yellow, "Advertencias:"));
    for (const w of r.warnings) lines.push(`  - ${w}`);
  }
  lines.push("", c(COLORS.dim, `Escaneado ${r.scannedAt} en ${(r.durationMs / 1000).toFixed(1)} s`));
  return lines.join("\n");
}
