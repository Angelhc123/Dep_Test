import type { Finding, ScanReport, Severity, Vulnerability } from "../domain/types.js";
import { packageUrl } from "./purl.js";

/**
 * SARIF 2.1.0 para GitHub Code Scanning (`github/codeql-action/upload-sarif`), igual que
 * Semgrep o Snyk. Una regla por falla y un resultado por dependencia afectada, anclado a su
 * manifiesto. `security-severity` (0–10) es lo que GitHub usa para clasificar la alerta.
 */

const LEVEL: Record<Severity, "error" | "warning" | "note"> = {
  critical: "error",
  high: "error",
  medium: "warning",
  low: "note",
  unknown: "note",
};

/** Puntaje representativo cuando no hay CVSS (rangos de GitHub: ≥9 crítica, ≥7 alta, ≥4 media). */
const SEVERITY_SCORE: Record<Severity, string> = {
  critical: "9.5",
  high: "8.0",
  medium: "5.5",
  low: "2.0",
  unknown: "0.0",
};

export const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";

function rule(v: Vulnerability, ecosystems: Set<string>) {
  const refs = v.references
    .slice(0, 5)
    .map((u) => `- ${u}`)
    .join("\n");
  return {
    id: v.id,
    name: v.id.replace(/[^A-Za-z0-9]/g, ""),
    shortDescription: { text: v.summary || v.id },
    fullDescription: { text: (v.details || v.summary || v.id).slice(0, 2000) },
    helpUri: `https://osv.dev/vulnerability/${encodeURIComponent(v.id)}`,
    help: {
      text: `${v.summary || v.id}\n\nIDs: ${[v.id, ...v.aliases.filter((a) => a !== v.id)].join(", ")}${refs ? `\n\nReferencias:\n${refs}` : ""}`,
    },
    defaultConfiguration: { level: LEVEL[v.severity] },
    properties: {
      "security-severity": typeof v.cvss === "number" ? v.cvss.toFixed(1) : SEVERITY_SCORE[v.severity],
      tags: ["security", "dependency", ...ecosystems],
      precision: "high",
      ...(v.cwes?.length ? { cwe: v.cwes } : {}),
    },
  };
}

function message(f: Finding, v: Vulnerability): string {
  const d = f.dependency;
  const how = d.direct ? "directa" : `transitiva (${d.path.join(" > ")})`;
  const fix = f.remediation?.recommended ?? f.minSafeVersion;
  return `${d.name}@${d.resolved} (${d.ecosystem}, ${how}) es vulnerable a ${v.id}: ${v.summary || "sin resumen"}.${
    fix ? ` Versión segura: ${fix}.` : v.fixedIn.length ? "" : " Sin versión corregida publicada."
  }`;
}

export function renderSarif(report: ScanReport): string {
  const rules = new Map<string, { rule: ReturnType<typeof rule>; ecosystems: Set<string> }>();
  for (const f of report.findings)
    for (const v of f.vulnerabilities) {
      const prev = rules.get(v.id);
      if (prev) prev.ecosystems.add(f.dependency.ecosystem);
      else
        rules.set(v.id, {
          rule: rule(v, new Set([f.dependency.ecosystem])),
          ecosystems: new Set([f.dependency.ecosystem]),
        });
    }
  const ruleIds = [...rules.keys()];
  const results = report.findings.flatMap((f) =>
    f.vulnerabilities.map((v) => ({
      ruleId: v.id,
      ruleIndex: ruleIds.indexOf(v.id),
      level: LEVEL[v.severity],
      message: { text: message(f, v) },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: f.dependency.sourceFile },
            region: { startLine: 1 },
          },
          logicalLocations: [{ name: packageUrl(f.dependency), kind: "package" }],
        },
      ],
      // Estable entre escaneos: GitHub no duplica la alerta si la falla sigue ahí.
      partialFingerprints: {
        "depscan/v1": `${f.dependency.ecosystem}|${f.dependency.name}|${f.dependency.resolved}|${v.id}`,
      },
    })),
  );
  return JSON.stringify(
    {
      $schema: SARIF_SCHEMA,
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: {
              name: "DepScan",
              version: report.scannerVersion,
              informationUri: "https://github.com/Angelhc123/Dep_Test",
              rules: [...rules.values()].map(({ rule: r, ecosystems }) => ({
                ...r,
                properties: { ...r.properties, tags: ["security", "dependency", ...ecosystems] },
              })),
            },
          },
          results,
          invocations: [{ executionSuccessful: true, endTimeUtc: report.scannedAt }],
        },
      ],
    },
    null,
    2,
  );
}
