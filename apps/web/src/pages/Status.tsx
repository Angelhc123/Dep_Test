import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  Bars,
  ChartCard,
  Donut,
  Dots,
  Heatmap,
  Kpis,
  TimeAreas,
  TimeLines,
  timeLabel,
  type SeriesDef,
} from "../components/charts";
import { Card, ErrorBox, Spinner, Stat } from "../components/ui";
import { api, type Analytics, type Metrics, type RangeKey } from "../lib/api";
import { RISK_COLOR, RISK_LABEL, SEVERITY_COLOR, SEVERITY_LABEL } from "../lib/format";

const TABS = [
  ["resumen", "Resumen"],
  ["trafico", "Tráfico"],
  ["escaneos", "Escaneos"],
  ["vulns", "Vulnerabilidades"],
  ["remediacion", "Remediación"],
  ["salud", "Salud"],
  ["fuentes", "Fuentes"],
  ["usuarios", "Usuarios"],
  ["infra", "Infraestructura"],
] as const;
type Tab = (typeof TABS)[number][0];

const RANGE_LABEL: Record<RangeKey, string> = {
  "1h": "1 hora",
  "24h": "24 horas",
  "7d": "7 días",
  "30d": "30 días",
  "1y": "1 año",
};

/** Las 8 fuentes del plan (§4); las que aún no están integradas se muestran como tales. */
const PLANNED_SOURCES: [string, string][] = [
  ["osv", "OSV"],
  ["nvd", "NVD"],
  ["kev", "CISA KEV"],
  ["epss", "EPSS"],
  ["deps.dev", "deps.dev"],
  ["oss-index", "OSS Index"],
  ["endoflife", "endoflife.date"],
  ["exploits", "Exploits públicos"],
];

const SEVERITIES = ["critical", "high", "medium", "low", "unknown"] as const;
const DAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

const fmtMs = (ms: number | null) =>
  ms === null ? "—" : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
const fmtBytes = (b: number) =>
  b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${(b / 1024).toFixed(0)} KB`;
const pct = (v: number | null) => (v === null ? "—" : `${v} %`);

/** Página "Estado": telemetría en vivo (Resumen) y persistente por rango (resto de pestañas). */
export function Status() {
  const [tab, setTab] = useState<Tab>("resumen");
  const [range, setRange] = useState<RangeKey>("24h");
  const q = useQuery({
    queryKey: ["metrics", range],
    queryFn: () => api.metrics(range),
    refetchInterval: tab === "resumen" ? 5000 : 30_000,
  });

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <div>
          <h1 className="text-2xl font-bold">Estado del sistema</h1>
          {q.data && (
            <p className="text-sm text-zinc-500">
              depscan {q.data.version} · activo hace {uptime(q.data.uptimeSeconds)} · {q.data.memoryMb} MB de
              memoria · datos agregados, sin información personal (umbral k = {q.data.analytics.kAnonymity}) ·{" "}
              <a className="underline" href="/metrics" target="_blank" rel="noreferrer">
                formato Prometheus
              </a>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <nav className="flex flex-wrap gap-1" role="tablist" aria-label="Secciones de telemetría">
            {TABS.map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={
                  "rounded-lg px-3 py-1.5 text-sm " +
                  (tab === id
                    ? "bg-zinc-900 font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800")
                }
              >
                {label}
              </button>
            ))}
          </nav>
          {tab !== "resumen" && (
            <label className="ml-auto flex items-center gap-2 text-sm">
              Rango
              <select
                value={range}
                onChange={(e) => setRange(e.target.value as RangeKey)}
                className="rounded-lg border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900"
              >
                {Object.entries(RANGE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </header>

      {q.isPending ? (
        <Spinner label="Cargando telemetría…" />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : (
        <>
          {tab === "resumen" && <Resumen m={q.data} />}
          {tab === "trafico" && <Trafico a={q.data.analytics} />}
          {tab === "escaneos" && <Escaneos a={q.data.analytics} />}
          {tab === "vulns" && <Vulnerabilidades a={q.data.analytics} />}
          {tab === "remediacion" && <Remediacion a={q.data.analytics} />}
          {tab === "salud" && <Salud a={q.data.analytics} />}
          {tab === "fuentes" && <Fuentes a={q.data.analytics} m={q.data} />}
          {tab === "usuarios" && <Usuarios a={q.data.analytics} m={q.data} />}
          {tab === "infra" && <Infra a={q.data.analytics} m={q.data} />}
        </>
      )}
    </div>
  );
}

const grid2 = "grid gap-4 lg:grid-cols-2";
const timeRows = (data: Record<string, unknown>[], keys: string[], stepMs: number) =>
  data.map((d) => [timeLabel(Number(d.t), stepMs), ...keys.map((k) => (d[k] as number | null) ?? null)]);

// ---------- Tráfico: gráficos 1–5 · indicadores HTTP (6) ----------
function Trafico({ a }: { a: Analytics }) {
  const h = a.http;
  const lat: SeriesDef[] = [
    { key: "p50", label: "p50" },
    { key: "p95", label: "p95" },
    { key: "p99", label: "p99" },
  ];
  const err: SeriesDef[] = [
    { key: "errors4xx", label: "Errores 4xx", color: "var(--series-4)" },
    { key: "errors5xx", label: "Errores 5xx", color: "var(--series-8)" },
  ];
  const status = Object.entries(h.byStatus)
    .sort()
    .map(([name, value]) => ({ name, value }));
  return (
    <div className="space-y-4">
      <Kpis
        items={[
          { label: "Peticiones en las últimas 24 h", value: h.requestsToday },
          { label: "Peticiones por minuto (última hora)", value: h.requestsPerMinute },
          { label: "Latencia p99 del rango", value: fmtMs(h.p99) },
          { label: "Errores del servidor (5xx)", value: `${h.errorRate5xx} %` },
          {
            label: "Ruta más usada en el minuto más lento",
            value: <span className="font-mono text-sm">{h.slowestRoute ?? "—"}</span>,
          },
          { label: "Respuestas 429 (límite de uso)", value: h.responses429 },
        ]}
      />
      <div className={grid2}>
        <ChartCard
          n={1}
          title="Latencia en el tiempo"
          note="p50 y p95 ponderados por peticiones; p99 = peor valor del intervalo"
          table={{
            columns: ["Momento", "p50", "p95", "p99"],
            rows: timeRows(h.series, ["p50", "p95", "p99"], a.stepMs),
          }}
        >
          <TimeLines data={h.series} series={lat} stepMs={a.stepMs} unit=" ms" />
        </ChartCard>
        <ChartCard
          n={2}
          title="Errores 4xx y 5xx"
          note="4xx: peticiones inválidas del cliente · 5xx: fallas del servidor"
          table={{
            columns: ["Momento", "4xx", "5xx"],
            rows: timeRows(h.series, ["errors4xx", "errors5xx"], a.stepMs),
          }}
        >
          <TimeAreas data={h.series} series={err} stepMs={a.stepMs} />
        </ChartCard>
        <ChartCard
          n={3}
          title="Peticiones por ruta"
          note="Las 12 rutas con más tráfico"
          table={{ columns: ["Ruta", "Peticiones"], rows: h.byRoute.map((r) => [r.route, r.count]) }}
        >
          <Bars data={h.byRoute.slice(0, 12)} x="route" y="count" label="Peticiones" horizontal />
        </ChartCard>
        <ChartCard
          n={4}
          title="Respuestas por código HTTP"
          table={{ columns: ["Clase", "Respuestas"], rows: status.map((s) => [s.name, s.value]) }}
        >
          <Donut data={status} />
        </ChartCard>
      </div>
      <ChartCard
        n={5}
        title="Peticiones por día y hora (UTC)"
        note="Más oscuro = más peticiones"
        table={{
          columns: ["Día", ...Array.from({ length: 24 }, (_, i) => `${i}h`)],
          rows: h.heatmap.map((r, i) => [DAYS[i]!, ...r]),
        }}
      >
        <Heatmap rows={DAYS} cols={Array.from({ length: 24 }, (_, i) => String(i))} values={h.heatmap} />
      </ChartCard>
    </div>
  );
}

// ---------- Escaneos: gráficos 6–10 · indicadores (8) ----------
function Escaneos({ a }: { a: Analytics }) {
  const s = a.scans;
  const origins: SeriesDef[] = s.byOrigin.keys.map((k) => ({ key: k, label: k }));
  return (
    <div className="space-y-4">
      <Kpis
        items={[
          { label: "Escaneos hoy (24 h)", value: s.today },
          { label: "Escaneos esta semana", value: s.week },
          { label: "Escaneos este mes", value: s.month },
          { label: "Duración media", value: fmtMs(s.avgDurationMs) },
          { label: "Duración p95", value: fmtMs(s.p95DurationMs) },
          { label: "Escaneos fallidos", value: `${s.failedPct} %` },
          { label: "Ecosistema más escaneado", value: s.topEcosystem ?? "—" },
          { label: "Dependencias por escaneo (media)", value: s.avgDependencies },
        ]}
      />
      <div className={grid2}>
        <ChartCard
          n={6}
          title="Duración de los escaneos"
          table={{ columns: ["Duración", "Escaneos"], rows: s.durationHistogram.map((b) => [b.label, b.n]) }}
        >
          <Bars data={s.durationHistogram} x="label" y="n" label="Escaneos" />
        </ChartCard>
        <ChartCard
          n={7}
          title="Duración media de cada etapa"
          note="Los 7 pasos del motor (leer y resolver van juntos)"
          table={{ columns: ["Etapa", "Media"], rows: s.stages.map((x) => [x.stage, fmtMs(x.avgMs)]) }}
        >
          <Bars data={s.stages} x="stage" y="avgMs" label="Media (ms)" horizontal unit=" ms" />
        </ChartCard>
        <ChartCard
          n={8}
          title="Escaneos por origen"
          note="Cliente (web, API) · fuente (subida, GitHub)"
          table={{
            columns: ["Momento", ...s.byOrigin.keys],
            rows: timeRows(s.byOrigin.series, s.byOrigin.keys, a.stepMs),
          }}
        >
          <TimeAreas data={s.byOrigin.series} series={origins} stepMs={a.stepMs} />
        </ChartCard>
        <ChartCard
          n={9}
          title="Dependencias analizadas por ecosistema"
          table={{
            columns: ["Ecosistema", "Dependencias"],
            rows: s.byEcosystem.map((e) => [e.ecosystem, e.deps]),
          }}
        >
          <Bars data={s.byEcosystem} x="ecosystem" y="deps" label="Dependencias" horizontal />
        </ChartCard>
        <ChartCard
          n={10}
          title="Tamaño de los proyectos"
          note="Número de dependencias por escaneo"
          table={{ columns: ["Dependencias", "Escaneos"], rows: s.sizeHistogram.map((b) => [b.label, b.n]) }}
        >
          <Bars data={s.sizeHistogram} x="label" y="n" label="Escaneos" />
        </ChartCard>
      </div>
    </div>
  );
}

// ---------- Vulnerabilidades: gráficos 11–17 · indicadores (10) ----------
function Vulnerabilidades({ a }: { a: Analytics }) {
  const v = a.vulns;
  const sev: SeriesDef[] = SEVERITIES.map((k) => ({
    key: k,
    label: SEVERITY_LABEL[k],
    color: SEVERITY_COLOR[k],
  }));
  const flags: SeriesDef[] = [
    { key: "kev", label: "Explotadas (KEV)" },
    { key: "malware", label: "Malware" },
    { key: "exploits", label: "Con exploit público" },
  ];
  const kNote = `Solo lo detectado en ${a.kAnonymity} o más proyectos distintos (privacidad)`;
  return (
    <div className="space-y-4">
      <Kpis
        items={[
          { label: "Vulnerabilidades únicas", value: v.unique },
          { label: "Críticas", value: v.critical },
          { label: "Altas", value: v.high },
          { label: "Explotadas activamente (KEV)", value: v.kev, hint: "Requiere la Fase 2 (CISA KEV)" },
          { label: "Paquetes maliciosos", value: v.malware, hint: "Requiere la Fase 1 (MAL-)" },
          { label: "Con exploit público", value: v.withExploit, hint: "Requiere la Fase 2" },
          { label: "EPSS medio", value: pct(v.avgEpss), hint: "Requiere la Fase 2 (EPSS)" },
          { label: "CVSS medio", value: v.avgCvss ?? "—" },
          {
            label: "Vulnerabilidad más frecuente",
            value: <span className="text-sm">{v.mostFrequentVuln ?? "—"}</span>,
          },
          {
            label: "Paquete más vulnerable",
            value: <span className="text-sm">{v.mostVulnerablePackage ?? "—"}</span>,
          },
        ]}
      />
      <div className={grid2}>
        <ChartCard
          n={11}
          title="Hallazgos por severidad"
          table={{
            columns: ["Momento", ...SEVERITIES.map((k) => SEVERITY_LABEL[k])],
            rows: timeRows(v.severitySeries, [...SEVERITIES], a.stepMs),
          }}
        >
          <TimeAreas data={v.severitySeries} series={sev} stepMs={a.stepMs} />
        </ChartCard>
        <ChartCard
          n={16}
          title="Explotadas, malware y exploits públicos"
          note="Se llena con las fases 1 y 2 del plan"
          table={{
            columns: ["Momento", "KEV", "Malware", "Exploits"],
            rows: timeRows(v.flagsSeries, ["kev", "malware", "exploits"], a.stepMs),
          }}
        >
          <TimeLines data={v.flagsSeries} series={flags} stepMs={a.stepMs} />
        </ChartCard>
        <ChartCard
          n={12}
          title="Top 10 paquetes vulnerables"
          note={kNote}
          table={{ columns: ["Paquete", "Proyectos"], rows: v.topPackages.map((p) => [p.key, p.projects]) }}
        >
          <Bars data={v.topPackages} x="key" y="projects" label="Proyectos" horizontal />
        </ChartCard>
        <ChartCard
          n={13}
          title="Top 10 vulnerabilidades más detectadas"
          note={kNote}
          table={{
            columns: ["Vulnerabilidad", "Proyectos"],
            rows: v.topVulns.map((p) => [p.key, p.projects]),
          }}
        >
          <Bars data={v.topVulns} x="key" y="projects" label="Proyectos" horizontal />
        </ChartCard>
        <ChartCard
          n={14}
          title="Distribución del CVSS"
          table={{ columns: ["CVSS", "Vulnerabilidades"], rows: v.cvssHistogram.map((b) => [b.label, b.n]) }}
        >
          <Bars data={v.cvssHistogram} x="label" y="n" label="Vulnerabilidades" />
        </ChartCard>
        <ChartCard
          n={15}
          title="EPSS frente a CVSS"
          note="Probabilidad de explotación frente a gravedad · se llena con la Fase 2"
          table={{
            columns: ["CVSS", "EPSS %", "KEV"],
            rows: v.epssScatter.map((d) => [d.cvss, d.epss, d.kev ? "sí" : "no"]),
          }}
        >
          <Dots
            groups={[
              { label: "No explotadas", data: v.epssScatter.filter((d) => !d.kev) },
              { label: "Explotadas (KEV)", data: v.epssScatter.filter((d) => d.kev) },
            ].filter((g) => g.data.length)}
            x="cvss"
            y="epss"
            xLabel="CVSS"
            yLabel="EPSS"
          />
        </ChartCard>
        <ChartCard
          n={17}
          title="Antigüedad de las vulnerabilidades detectadas"
          note="Tiempo entre su publicación y el escaneo que la encontró"
          table={{ columns: ["Antigüedad", "Detecciones"], rows: v.ageHistogram.map((b) => [b.label, b.n]) }}
        >
          <Bars data={v.ageHistogram} x="label" y="n" label="Detecciones" />
        </ChartCard>
      </div>
    </div>
  );
}

// ---------- Remediación: gráficos 18–20 · indicadores (5) ----------
function Remediacion({ a }: { a: Analytics }) {
  const r = a.remediation;
  const fix = [
    { name: "Con versión segura", value: r.fix.upgrade ?? 0 },
    { name: "Sin corrección", value: r.fix["no-fix"] ?? 0 },
    { name: "Desconocido", value: r.fix.unknown ?? 0 },
  ].filter((d) => d.value);
  const bumps = [
    { kind: "Misma versión mayor", n: r.bumps.minor },
    { kind: "Cambia la versión mayor", n: r.bumps.major },
  ];
  const ba = [
    { kind: "Mejoraron", n: r.beforeAfter.improved },
    { kind: "Igual", n: r.beforeAfter.same },
    { kind: "Empeoraron", n: r.beforeAfter.worse },
  ];
  return (
    <div className="space-y-4">
      <Kpis
        items={[
          { label: "Hallazgos con versión segura", value: `${r.withSafeVersionPct} %` },
          { label: "Hallazgos sin corrección", value: `${r.noFixPct} %` },
          { label: "Requieren actualización mayor", value: `${r.majorPct} %` },
          {
            label: "Quick Fix aplicados (VS Code)",
            value: r.quickFixes,
            hint: `Anónimo; respeta la telemetría de VS Code · ${a.extension?.scans ?? 0} escaneos y ${a.extension?.fixAll ?? 0} "corregir todas" desde el editor`,
          },
          { label: "Proyectos de rojo a verde", value: r.beforeAfter.redToGreen },
        ]}
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <ChartCard
          n={18}
          title="¿Tienen solución?"
          table={{ columns: ["Estado", "Hallazgos"], rows: fix.map((d) => [d.name, d.value]) }}
        >
          <Donut data={fix} colors={[RISK_COLOR.green, RISK_COLOR.red, "var(--chart-axis)"]} />
        </ChartCard>
        <ChartCard
          n={19}
          title="Tipo de actualización recomendada"
          table={{ columns: ["Tipo", "Hallazgos"], rows: bumps.map((b) => [b.kind, b.n]) }}
        >
          <Bars data={bumps} x="kind" y="n" label="Hallazgos" />
        </ChartCard>
        <ChartCard
          n={20}
          title="Riesgo antes y después"
          note="Proyectos escaneados 2+ veces: primer frente a último semáforo"
          table={{ columns: ["Resultado", "Proyectos"], rows: ba.map((b) => [b.kind, b.n]) }}
        >
          <Bars
            data={ba}
            x="kind"
            y="n"
            label="Proyectos"
            colors={[RISK_COLOR.green, "var(--chart-axis)", RISK_COLOR.red]}
          />
        </ChartCard>
      </div>
    </div>
  );
}

// ---------- Salud: gráficos 21–22 · indicadores (5) ----------
const ALERT_LABEL: Record<string, string> = {
  malware: "Malware",
  deprecated: "Deprecados",
  yanked: "Versiones retiradas",
  eol: "Sin soporte (EOL)",
  unmaintained: "Abandonados",
  "low-scorecard": "Scorecard bajo",
  license: "Licencia en riesgo",
  "unpinned-action": "Acción sin fijar",
};
function Salud({ a }: { a: Analytics }) {
  const k = a.health.alertsByKind;
  const alerts = Object.entries(k).map(([kind, n]) => ({ kind: ALERT_LABEL[kind] ?? kind, n }));
  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-500">
        Las alertas de salud llegan con las fases 1 (deprecados, retirados, malware) y 7 (fin de soporte,
        Scorecard, licencias) del plan.
      </p>
      <Kpis
        items={[
          { label: "Paquetes deprecados", value: k.deprecated ?? 0 },
          { label: "Versiones retiradas (yanked)", value: k.yanked ?? 0 },
          { label: "Componentes sin soporte (EOL)", value: k.eol ?? 0 },
          { label: "Dependencias abandonadas", value: k.unmaintained ?? 0 },
          { label: "Licencias en riesgo", value: k.license ?? 0 },
        ]}
      />
      <div className={grid2}>
        <ChartCard
          n={21}
          title="Alertas por tipo"
          table={{ columns: ["Tipo", "Alertas"], rows: alerts.map((x) => [x.kind, x.n]) }}
        >
          <Bars data={alerts} x="kind" y="n" label="Alertas" horizontal />
        </ChartCard>
        <ChartCard
          n={22}
          title="Runtimes y frameworks sin soporte"
          table={{ columns: ["Producto", "Proyectos"], rows: a.health.eol.map((e) => [e.product, e.n]) }}
        >
          <Bars data={a.health.eol} x="product" y="n" label="Proyectos" horizontal />
        </ChartCard>
      </div>
    </div>
  );
}

// ---------- Fuentes: gráficos 23–25 · indicadores (8 fuentes + 3 de caché) ----------
function Fuentes({ a, m }: { a: Analytics; m: Metrics }) {
  const s = a.sources;
  const defs: SeriesDef[] = s.names.map((n) => ({ key: n, label: n }));
  const byName = new Map(s.list.map((x) => [x.source, x]));
  const last = (t: number | null) => (t ? new Date(t).toLocaleString("es-PE") : "sin llamadas");
  return (
    <div className="space-y-4">
      <Kpis
        items={PLANNED_SOURCES.map(([id, label]) => {
          const x = byName.get(id);
          return {
            label: `${label}: ${x ? last(x.lastCall) : "sin integrar"}`,
            value: x ? x.status : "—",
          };
        })}
      />
      <Kpis
        items={[
          { label: "Tamaño de la caché", value: fmtBytes(a.cache.bytes) },
          {
            label: "Entradas por fuente",
            value: (
              <span className="text-sm">
                {a.cache.bySource.map((c) => `${c.source} ${c.entries}`).join(" · ") || `${m.cache.entries}`}
              </span>
            ),
          },
          { label: "Peticiones externas ahorradas (caché)", value: s.savedRequests },
        ]}
      />
      <div className={grid2}>
        <ChartCard
          n={23}
          title="Latencia media por fuente"
          table={{ columns: ["Momento", ...s.names], rows: timeRows(s.latency, s.names, a.stepMs) }}
        >
          <TimeLines data={s.latency} series={defs} stepMs={a.stepMs} unit=" ms" />
        </ChartCard>
        <ChartCard
          n={24}
          title="Errores por fuente"
          note="Incluye límites de uso (429) y caídas"
          table={{ columns: ["Momento", ...s.names], rows: timeRows(s.errors, s.names, a.stepMs) }}
        >
          <TimeLines data={s.errors} series={defs} stepMs={a.stepMs} />
        </ChartCard>
        <ChartCard
          n={25}
          title="Tasa de aciertos de la caché por fuente"
          table={{ columns: ["Momento", ...s.names], rows: timeRows(s.hitRate, s.names, a.stepMs) }}
        >
          <TimeLines data={s.hitRate} series={defs} stepMs={a.stepMs} unit=" %" />
        </ChartCard>
        <Card className="overflow-x-auto">
          <h3 className="mb-2 font-semibold">Detalle por fuente</h3>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr>
                <th className="py-1 pr-2">Fuente</th>
                <th className="py-1 pr-2 text-right">Llamadas</th>
                <th className="py-1 pr-2 text-right">Errores</th>
                <th className="py-1 pr-2 text-right">429</th>
                <th className="py-1 pr-2 text-right">Media</th>
                <th className="py-1 text-right">Caché</th>
              </tr>
            </thead>
            <tbody>
              {s.list.map((x) => (
                <tr key={x.source} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="py-1 pr-2">{x.source}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">{x.calls}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">{x.errors}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">{x.rateLimited}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">{fmtMs(x.avgMs)}</td>
                  <td className="py-1 text-right tabular-nums">{pct(x.hitRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}

// ---------- Usuarios (agregado): gráficos 26–28 · indicadores (6) ----------
function Usuarios({ a, m }: { a: Analytics; m: Metrics }) {
  const u = a.users;
  const anon = m.sessions.active - m.sessions.loggedIn;
  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-500">
        Solo cuentan los usuarios que aceptaron las estadísticas de uso, identificados con un seudónimo. Nunca
        se muestra quién es quién.
      </p>
      <Kpis
        items={[
          { label: "Usuarios registrados", value: m.sessions.users },
          { label: "Activos en 24 h", value: u.active24h },
          { label: "Activos en 7 días", value: u.active7d },
          { label: "Nuevos esta semana", value: u.newThisWeek },
          { label: "Sesiones anónimas / con cuenta", value: `${anon} / ${m.sessions.loggedIn}` },
          { label: "Con GitHub vinculado", value: `${u.githubLinkedPct} %` },
        ]}
      />
      <div className={grid2}>
        <ChartCard
          n={26}
          title="Usuarios activos"
          table={{ columns: ["Momento", "Usuarios"], rows: timeRows(u.active, ["users"], a.stepMs) }}
        >
          <TimeLines
            data={u.active}
            series={[{ key: "users", label: "Usuarios activos" }]}
            stepMs={a.stepMs}
          />
        </ChartCard>
        <ChartCard
          n={28}
          title="Uso de funciones"
          table={{ columns: ["Función", "Usos"], rows: u.features.map((f) => [f.event, f.n]) }}
        >
          <Bars data={u.features} x="event" y="n" label="Usos" horizontal />
        </ChartCard>
      </div>
      <ChartCard
        n={27}
        title="Retención por cohorte semanal"
        note={`% de cada cohorte que vuelve en las semanas siguientes · cohortes de menos de ${a.kAnonymity} usuarios, rayadas (ocultas)`}
        table={{
          columns: ["Cohorte", "Usuarios", ...Array.from({ length: 8 }, (_, i) => `S${i}`)],
          rows: u.cohorts.map((c) => [
            c.week,
            c.size < a.kAnonymity ? `< ${a.kAnonymity}` : c.size,
            ...(c.retention ?? Array(8).fill(null)),
          ]),
        }}
      >
        <Heatmap
          rows={u.cohorts.map((c) => c.week)}
          cols={Array.from({ length: 8 }, (_, i) => `S${i}`)}
          values={u.cohorts.map((c) => c.retention ?? Array<null>(8).fill(null))}
          format={(v) => `${v} %`}
        />
      </ChartCard>
    </div>
  );
}

// ---------- Infraestructura: gráficos 29–30 · indicadores (4) ----------
function Infra({ a, m }: { a: Analytics; m: Metrics }) {
  const tables: SeriesDef[] = a.infra.dbTables.slice(0, 8).map((t) => ({ key: t, label: t }));
  return (
    <div className="space-y-4">
      <Kpis
        items={[
          { label: "Tamaño de la base de datos", value: fmtBytes(a.infra.dbBytes) },
          {
            label: "Versión desplegada",
            value: `${m.version}${a.infra.commit ? ` · ${a.infra.commit}` : ""}`,
          },
          { label: "Tiempo en marcha", value: uptime(m.uptimeSeconds) },
          { label: "Memoria (RSS)", value: `${m.memoryMb} MB` },
        ]}
      />
      <ChartCard
        n={29}
        title="Memoria y CPU"
        note="Dos medidas de distinta escala: un gráfico para cada una"
        table={{
          columns: ["Momento", "Memoria (MB)", "CPU (%)"],
          rows: timeRows(a.http.series, ["rssMb", "cpuPct"], a.stepMs),
        }}
      >
        <div className={grid2}>
          <TimeLines
            data={a.http.series}
            series={[{ key: "rssMb", label: "Memoria" }]}
            stepMs={a.stepMs}
            unit=" MB"
          />
          <TimeLines
            data={a.http.series}
            series={[{ key: "cpuPct", label: "CPU", color: "var(--series-7)" }]}
            stepMs={a.stepMs}
            unit=" %"
          />
        </div>
      </ChartCard>
      <ChartCard
        n={30}
        title="Crecimiento de la base de datos por tabla"
        note="Filas por tabla (foto diaria); las 8 tablas más grandes"
        table={{
          columns: ["Día", ...a.infra.dbTables],
          rows: a.infra.dbGrowth.map((d) => [
            String(d.day),
            ...a.infra.dbTables.map((t) => Number(d[t] ?? 0)),
          ]),
        }}
      >
        <DbGrowth data={a.infra.dbGrowth} series={tables} />
      </ChartCard>
    </div>
  );
}

function DbGrowth({ data, series }: { data: Record<string, string | number>[]; series: SeriesDef[] }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data} margin={{ left: -8, right: 8, top: 6, bottom: 0 }}>
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis dataKey="day" tick={{ fontSize: 11, fill: "var(--chart-axis)" }} />
        <YAxis tick={{ fontSize: 11, fill: "var(--chart-axis)" }} width={52} />
        <Tooltip
          contentStyle={{
            background: "var(--chart-surface)",
            border: "1px solid var(--chart-grid)",
            borderRadius: 8,
            fontSize: 12,
          }}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        {series.map((s, i) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            name={s.label}
            stackId="1"
            maxBarSize={48}
            fill={`var(--series-${i + 1})`}
            stroke="var(--chart-surface)"
            strokeWidth={1}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Pestaña "Resumen": telemetría en vivo del proceso (memoria, se actualiza cada 5 s). */
function Resumen({ m }: { m: Metrics }) {
  return (
    <div className="space-y-6">
      <section aria-label="Resumen">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat value={m.http.requests} label="Peticiones atendidas" />
          <Stat value={`${m.http.latencyMs.p95} ms`} label="Latencia p95" />
          <Stat
            value={`${m.http.errorRate} %`}
            label="Errores del servidor (5xx)"
            color={m.http.errorRate > 1 ? RISK_COLOR.red : RISK_COLOR.green}
          />
          <Stat value={m.scans.total} label="Escaneos desde el arranque" />
        </div>
      </section>

      <div className="grid gap-4 md:grid-cols-[3fr_2fr]">
        <Card>
          <h2 className="font-semibold">Peticiones por minuto</h2>
          <p className="mb-2 text-xs text-zinc-500">
            Última hora · la latencia está en la pestaña Tráfico (un eje por gráfico)
          </p>
          <ActivityChart series={m.series} />
        </Card>
        <Card>
          <h2 className="font-semibold">Escaneos por minuto</h2>
          <p className="mb-2 text-xs text-zinc-500">Última hora</p>
          <ScansChart series={m.series} />
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <h2 className="mb-3 font-semibold">Sesiones</h2>
          <Rows
            rows={[
              ["Sesiones vigentes", m.sessions.active],
              ["Con cuenta iniciada", m.sessions.loggedIn],
              ["Usuarios registrados", m.sessions.users],
            ]}
          />
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Historial</h2>
          <Rows
            rows={[
              ["Escaneos guardados", m.history.scansStored],
              ["Dependencias analizadas*", m.scans.dependencies],
              ["Dependencias vulnerables*", m.scans.vulnerableDependencies],
              ["Escaneos fallidos*", m.scans.failed],
            ]}
          />
          <p className="mt-2 text-xs text-zinc-500">* desde el último arranque</p>
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Caché (OSV, NVD, registros)</h2>
          <Rows
            rows={[
              ["Tasa de aciertos", `${m.cache.hitRate} %`],
              ["Aciertos / fallos", `${m.cache.hits} / ${m.cache.misses}`],
              ["Entradas vigentes", m.cache.entries],
            ]}
          />
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-[1fr_2fr]">
        <Card>
          <h2 className="mb-3 font-semibold">Escaneos por semáforo</h2>
          <RiskBars byRisk={m.scans.byRisk} total={m.scans.total} />
          <p className="mt-3 text-sm text-zinc-500">
            Duración: p50 {(m.scans.durationMs.p50 / 1000).toFixed(1)} s · p95{" "}
            {(m.scans.durationMs.p95 / 1000).toFixed(1)} s
          </p>
        </Card>
        <Card className="overflow-x-auto">
          <h2 className="mb-3 font-semibold">Rutas más usadas</h2>
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-zinc-500">
              <tr>
                <th className="py-1 pr-3">Ruta</th>
                <th className="py-1 pr-3 text-right">Peticiones</th>
                <th className="py-1 pr-3 text-right">Errores 5xx</th>
                <th className="py-1 text-right">p95</th>
              </tr>
            </thead>
            <tbody>
              {m.http.routes.slice(0, 10).map((r) => (
                <tr key={r.route} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="py-1.5 pr-3 font-mono text-xs">{r.route}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{r.count}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{r.errors}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.p95Ms} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}

const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" });

function ActivityChart({ series }: { series: Metrics["series"] }) {
  const data = series.map((p) => ({ ...p, hora: hora(p.t) }));
  return (
    <div className="h-56 w-full" role="img" aria-label="Peticiones por minuto de la última hora">
      <ResponsiveContainer>
        <BarChart data={data} margin={{ left: -12, right: 4, top: 6, bottom: 0 }}>
          <CartesianGrid
            strokeDasharray="3 3"
            stroke="currentColor"
            className="text-zinc-200 dark:text-zinc-800"
            vertical={false}
          />
          <XAxis dataKey="hora" stroke="currentColor" className="text-xs text-zinc-400" minTickGap={24} />
          <YAxis allowDecimals={false} stroke="currentColor" className="text-xs text-zinc-400" />
          <Tooltip contentStyle={{ borderRadius: 8, fontSize: 12 }} />
          <Bar
            dataKey="requests"
            name="Peticiones"
            fill="var(--series-1)"
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function ScansChart({ series }: { series: Metrics["series"] }) {
  const data = series.map((p) => ({ ...p, hora: hora(p.t) }));
  return (
    <div className="h-56 w-full" role="img" aria-label="Escaneos por minuto de la última hora">
      <ResponsiveContainer>
        <BarChart data={data} margin={{ left: -20, right: 4, top: 6, bottom: 0 }}>
          <CartesianGrid
            strokeDasharray="3 3"
            stroke="currentColor"
            className="text-zinc-200 dark:text-zinc-800"
            vertical={false}
          />
          <XAxis dataKey="hora" stroke="currentColor" className="text-xs text-zinc-400" minTickGap={24} />
          <YAxis allowDecimals={false} stroke="currentColor" className="text-xs text-zinc-400" />
          <Tooltip contentStyle={{ borderRadius: 8, fontSize: 12 }} />
          <Bar
            dataKey="scans"
            name="Escaneos"
            fill="var(--series-3)"
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function Rows({ rows }: { rows: [string, string | number][] }) {
  return (
    <dl className="space-y-1.5 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3">
          <dt className="text-zinc-500">{k}</dt>
          <dd className="font-semibold tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function RiskBars({ byRisk, total }: { byRisk: Metrics["scans"]["byRisk"]; total: number }) {
  if (!total) return <p className="text-sm text-zinc-500">Aún no hay escaneos desde el arranque.</p>;
  return (
    <ul className="space-y-2">
      {(["red", "yellow", "green"] as const).map((risk) => {
        const n = byRisk[risk] ?? 0;
        return (
          <li key={risk} className="text-sm">
            <div className="flex justify-between">
              <span>{RISK_LABEL[risk]}</span>
              <span className="tabular-nums">{n}</span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-zinc-100 dark:bg-zinc-800">
              <div
                className="h-2 rounded-full"
                style={{ width: `${(100 * n) / total}%`, backgroundColor: RISK_COLOR[risk] }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function uptime(s: number): string {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
}
