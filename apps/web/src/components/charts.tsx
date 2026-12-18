import { useState, type ReactNode } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { Card } from "./ui";

/**
 * Piezas de gráficos de la página Estado. Reglas (guía de visualización):
 * - colores categóricos en orden fijo (--series-1…8, index.css), nunca ciclados;
 * - un solo eje Y por gráfico; medidas de distinta escala van en gráficos separados;
 * - marcas finas (líneas de 2 px, barras con 4 px de radio y 2 px de separación);
 * - tooltip en todos; leyenda con 2+ series; vista de tabla en todos (accesibilidad y
 *   compensación del bajo contraste de algunos tonos en modo claro);
 * - el texto usa los colores de texto, nunca el color de la serie.
 */

export const SERIES = Array.from({ length: 8 }, (_, i) => `var(--series-${i + 1})`);
const GRID = "var(--chart-grid)";
const AXIS = { fontSize: 11, fill: "var(--chart-axis)" };
const HEIGHT = 220;

/** Etiqueta de tiempo según el paso del rango. */
export function timeLabel(t: number, stepMs: number): string {
  const d = new Date(t);
  if (stepMs >= 86_400_000) return d.toLocaleDateString("es-PE", { day: "2-digit", month: "short" });
  if (stepMs >= 3_600_000)
    return d.toLocaleString("es-PE", { day: "2-digit", month: "short", hour: "2-digit" });
  return d.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" });
}

const tooltipStyle = {
  contentStyle: {
    background: "var(--chart-surface)",
    border: "1px solid var(--chart-grid)",
    borderRadius: 8,
    fontSize: 12,
  },
  labelStyle: { color: "var(--chart-axis)" },
};

type Datum = Record<string, string | number | boolean | null>;

/** Tarjeta de gráfico con título, explicación y botón "Ver tabla". */
export function ChartCard({
  n,
  title,
  note,
  table,
  children,
  className = "",
}: {
  /** Número del gráfico en el plan (docs/planificacion/PLAN_AMPLIACION.md §13.4). */
  n?: number;
  title: string;
  note?: ReactNode;
  table: { columns: string[]; rows: (string | number | null)[][] };
  children: ReactNode;
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const empty = table.rows.length === 0;
  return (
    <Card className={`min-w-0 ${className}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">
            {n !== undefined && <span className="mr-1 text-xs text-zinc-400">#{n}</span>}
            {title}
          </h3>
          {note && <p className="text-xs text-zinc-500">{note}</p>}
        </div>
        {!empty && (
          <button
            onClick={() => setShowTable((v) => !v)}
            className="shrink-0 rounded border border-zinc-300 px-2 py-0.5 text-xs hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            aria-pressed={showTable}
          >
            {showTable ? "Ver gráfico" : "Ver tabla"}
          </button>
        )}
      </div>
      <div className="mt-2">
        {empty ? (
          <div className="flex h-24 items-center justify-center text-sm text-zinc-500">
            Sin datos en este rango
          </div>
        ) : showTable ? (
          <div className="max-h-64 overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-white text-left text-zinc-500 dark:bg-zinc-900">
                <tr>
                  {table.columns.map((c) => (
                    <th key={c} className="py-1 pr-2">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((r, i) => (
                  <tr key={i} className="border-t border-zinc-100 dark:border-zinc-800">
                    {r.map((v, j) => (
                      <td key={j} className="py-1 pr-2 tabular-nums">
                        {v ?? "—"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          children
        )}
      </div>
    </Card>
  );
}

/** Pocos puntos con valor: se dibujan marcadores para que la línea no desaparezca. */
const sparse = (data: Datum[], key: string) =>
  data.filter((d) => d[key] !== null && d[key] !== undefined).length <= 12;

export interface SeriesDef {
  key: string;
  label: string;
  /** Color fijo de la serie (por defecto, su posición en la paleta categórica). */
  color?: string;
}

/** Líneas en el tiempo (un solo eje Y). */
export function TimeLines({
  data,
  series,
  stepMs,
  unit = "",
}: {
  data: Datum[];
  series: SeriesDef[];
  stepMs: number;
  unit?: string;
}) {
  return (
    <ResponsiveContainer width="100%" height={HEIGHT}>
      <LineChart data={data} margin={{ left: -8, right: 8, top: 6, bottom: 0 }}>
        <CartesianGrid stroke={GRID} vertical={false} />
        <XAxis dataKey="t" tickFormatter={(t: number) => timeLabel(t, stepMs)} tick={AXIS} minTickGap={24} />
        <YAxis tick={AXIS} unit={unit} width={52} />
        <Tooltip {...tooltipStyle} labelFormatter={(t) => timeLabel(Number(t), stepMs)} />
        {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
        {series.map((s, i) => (
          <Line
            key={s.key}
            dataKey={s.key}
            name={s.label}
            stroke={s.color ?? SERIES[i]}
            strokeWidth={2}
            dot={
              sparse(data, s.key)
                ? { r: 4, strokeWidth: 2, stroke: "var(--chart-surface)", fill: s.color ?? SERIES[i] }
                : false
            }
            activeDot={{ r: 4 }}
            connectNulls
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

/** Áreas apiladas en el tiempo (partes de un total). */
export function TimeAreas({ data, series, stepMs }: { data: Datum[]; series: SeriesDef[]; stepMs: number }) {
  return (
    <ResponsiveContainer width="100%" height={HEIGHT}>
      <AreaChart data={data} margin={{ left: -8, right: 8, top: 6, bottom: 0 }}>
        <CartesianGrid stroke={GRID} vertical={false} />
        <XAxis dataKey="t" tickFormatter={(t: number) => timeLabel(t, stepMs)} tick={AXIS} minTickGap={24} />
        <YAxis tick={AXIS} allowDecimals={false} width={44} />
        <Tooltip {...tooltipStyle} labelFormatter={(t) => timeLabel(Number(t), stepMs)} />
        {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
        {series.map((s, i) => (
          <Area
            key={s.key}
            dataKey={s.key}
            name={s.label}
            stackId="1"
            stroke="var(--chart-surface)"
            strokeWidth={1}
            fill={s.color ?? SERIES[i]}
            fillOpacity={0.9}
            isAnimationActive={false}
          />
        ))}
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Barras de una sola serie (magnitud por categoría). Horizontal para etiquetas largas. */
export function Bars({
  data,
  x,
  y,
  label,
  horizontal = false,
  color = SERIES[0],
  colors,
  unit = "",
}: {
  data: Datum[];
  x: string;
  y: string;
  label: string;
  horizontal?: boolean;
  color?: string;
  /** Color por barra (solo para estados, p. ej. severidad). */
  colors?: string[];
  unit?: string;
}) {
  const height = horizontal ? Math.max(HEIGHT, data.length * 26 + 30) : HEIGHT;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart
        data={data}
        layout={horizontal ? "vertical" : "horizontal"}
        margin={{ left: horizontal ? 8 : -8, right: 12, top: 6, bottom: 0 }}
        barCategoryGap={2}
      >
        <CartesianGrid stroke={GRID} vertical={horizontal} horizontal={!horizontal} />
        {horizontal ? (
          <>
            <XAxis type="number" tick={AXIS} allowDecimals={false} unit={unit} />
            <YAxis type="category" dataKey={x} tick={AXIS} width={150} interval={0} />
          </>
        ) : (
          <>
            <XAxis dataKey={x} tick={AXIS} interval={0} />
            <YAxis tick={AXIS} allowDecimals={false} unit={unit} width={44} />
          </>
        )}
        <Tooltip {...tooltipStyle} cursor={{ fill: "var(--chart-grid)", opacity: 0.4 }} />
        <Bar
          dataKey={y}
          name={label}
          fill={color}
          radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]}
          maxBarSize={28}
          isAnimationActive={false}
        >
          {colors && data.map((_, i) => <Cell key={i} fill={colors[i % colors.length]} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Dona: partes de un total (pocas categorías, con leyenda y porcentaje en el tooltip). */
export function Donut({ data, colors }: { data: { name: string; value: number }[]; colors?: string[] }) {
  const total = data.reduce((a, d) => a + d.value, 0);
  return (
    <ResponsiveContainer width="100%" height={HEIGHT}>
      <PieChart>
        <Pie
          data={data}
          dataKey="value"
          nameKey="name"
          innerRadius="55%"
          outerRadius="85%"
          paddingAngle={1}
          stroke="var(--chart-surface)"
          strokeWidth={2}
          isAnimationActive={false}
        >
          {data.map((_, i) => (
            <Cell key={i} fill={(colors ?? SERIES)[i % 8]} />
          ))}
        </Pie>
        <Tooltip
          {...tooltipStyle}
          formatter={(v) => `${v} (${total ? Math.round((100 * Number(v)) / total) : 0} %)`}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
      </PieChart>
    </ResponsiveContainer>
  );
}

/** Dispersión de dos medidas (máx. 2 grupos: la paleta valida 3 colores para todos los pares). */
export function Dots({
  groups,
  x,
  y,
  xLabel,
  yLabel,
}: {
  groups: { label: string; data: Datum[] }[];
  x: string;
  y: string;
  xLabel: string;
  yLabel: string;
}) {
  return (
    <ResponsiveContainer width="100%" height={HEIGHT}>
      <ScatterChart margin={{ left: -8, right: 8, top: 6, bottom: 0 }}>
        <CartesianGrid stroke={GRID} />
        <XAxis type="number" dataKey={x} name={xLabel} tick={AXIS} domain={[0, 10]} />
        <YAxis type="number" dataKey={y} name={yLabel} tick={AXIS} unit="%" width={44} />
        <ZAxis range={[64, 64]} />
        <Tooltip {...tooltipStyle} />
        {groups.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
        {groups.map((g, i) => (
          <Scatter
            key={g.label}
            name={g.label}
            data={g.data}
            fill={SERIES[i]}
            stroke="var(--chart-surface)"
            strokeWidth={2}
            isAnimationActive={false}
          />
        ))}
      </ScatterChart>
    </ResponsiveContainer>
  );
}

/**
 * Mapa de calor con escala secuencial de un solo tono (azul, de claro a oscuro).
 * Cada celda tiene su valor en el tooltip (title) y el gráfico tiene vista de tabla.
 */
export function Heatmap({
  rows,
  cols,
  values,
  format = (v) => String(v),
}: {
  rows: string[];
  cols: string[];
  values: (number | null)[][];
  format?: (v: number) => string;
}) {
  const max = Math.max(1, ...values.flat().map((v) => v ?? 0));
  return (
    <div className="overflow-x-auto">
      <table className="border-separate" style={{ borderSpacing: 2 }}>
        <thead>
          <tr>
            <th />
            {cols.map((c) => (
              <th key={c} className="px-0.5 text-[10px] font-normal text-zinc-500">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r}>
              <th className="pr-2 text-right text-xs font-normal text-zinc-500">{r}</th>
              {cols.map((c, j) => {
                const v = values[i]?.[j] ?? null;
                return (
                  <td
                    key={c}
                    title={`${r} · ${c}: ${v === null ? "oculto (< k)" : format(v)}`}
                    className="h-5 min-w-5 rounded"
                    style={{
                      background:
                        v === null
                          ? "repeating-linear-gradient(45deg, var(--chart-grid) 0 2px, transparent 2px 5px)"
                          : `color-mix(in oklab, var(--series-1) ${Math.round(8 + (92 * v) / max)}%, var(--chart-surface))`,
                    }}
                  />
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Rejilla de indicadores (texto). */
export function Kpis({ items }: { items: { label: string; value: ReactNode; hint?: string }[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-5">
      {items.map((k) => (
        <Card key={k.label} className="min-w-0">
          <div className="truncate text-xl font-bold tabular-nums" title={String(k.value ?? "")}>
            {k.value ?? "—"}
          </div>
          <div className="text-xs text-zinc-500" title={k.hint}>
            {k.label}
          </div>
        </Card>
      ))}
    </div>
  );
}
