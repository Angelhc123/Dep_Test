// Genera docs/diccionario/DICCIONARIO_DATOS.md a partir del esquema real de SQLite.
// Aplica las migraciones de apps/api (requiere `tsc -b apps/api`) sobre una base en memoria
// y lee tablas, columnas, claves e índices con PRAGMA. Las descripciones viven aquí abajo.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Database } from "../apps/api/dist/db.js";

const SALIDA = process.argv[2] ?? "docs/diccionario/DICCIONARIO_DATOS.md";

const TABLAS = {
  scans: "Historial de escaneos. Guarda el resumen para el listado y el reporte completo en JSON.",
  cache: "Caché persistente de las respuestas de las fuentes externas (OSV, NVD, registros, deps.dev, KEV, EPSS, endoflife.date…).",
  users: "Cuentas de usuario creadas al iniciar sesión con Google o GitHub.",
  identities: "Proveedores de identidad vinculados a cada usuario (una cuenta puede tener Google y GitHub).",
  sessions: "Sesiones de navegador (anónimas o de usuario), referenciadas por la cookie de sesión.",
  consents: "Consentimientos del titular (Ley 29733), por tipo y versión de la política de privacidad.",
  admin_audit: "Auditoría: cada consulta del administrador a la telemetría (se conserva 1 año).",
  metrics_minute:
    "Telemetría HTTP y de proceso agregada por minuto (se conserva 7 días y se compacta en horas).",
  metrics_hour: "Telemetría agregada por hora (se conserva 90 días y se compacta en días).",
  metrics_day: "Telemetría agregada por día (se conserva 2 años).",
  source_calls: "Llamadas a cada fuente externa (OSV, NVD, registros…) agregadas por minuto.",
  scan_events:
    "Un registro por escaneo, sin el nombre del proyecto: duración, etapas, ecosistemas y resultado (1 año).",
  finding_stats:
    "Hallazgos agregados por día y proyecto seudónimo; alimenta los rankings con umbral k = 5 (1 año).",
  alert_stats: "Alertas de salud agregadas por día y tipo (deprecados, sin soporte, malware…).",
  feature_events: "Uso de funciones con seudónimo; solo con consentimiento de estadísticas (90 días).",
  db_stats_daily: "Foto diaria del número de filas de cada tabla (crecimiento de la base de datos).",
  extension_events:
    "Conteos diarios anónimos de la extensión de VS Code (escaneos y correcciones); sin usuario, IP ni proyecto (1 año).",
};

const METRICAS_AGREGADAS = (unidad) => ({
  t: `Inicio de la ${unidad} (ms desde 1970, UTC).`,
  requests: "Peticiones HTTP atendidas.",
  errors_4xx: "Respuestas 4xx (errores del cliente).",
  errors_5xx: "Respuestas 5xx (errores del servidor).",
  p50: "Latencia mediana (ms), ponderada por peticiones.",
  p95: "Latencia percentil 95 (ms), ponderada por peticiones.",
  p99: "Latencia percentil 99 (ms): el peor valor del periodo.",
  scans: "Escaneos completados.",
  cache_hits: "Aciertos de caché.",
  cache_misses: "Fallos de caché.",
  rss_mb: "Memoria residente media del proceso (MB).",
  cpu_pct: "Uso medio de CPU del proceso (%).",
  by_route_json: "Peticiones por ruta (método y patrón, nunca la URL concreta) en JSON.",
  by_status_json: "Peticiones por clase de código HTTP (2xx, 4xx, 5xx, 429) en JSON.",
});

const COLUMNAS = {
  metrics_hour: METRICAS_AGREGADAS("hora"),
  metrics_day: METRICAS_AGREGADAS("día"),
  scans: {
    id: "Identificador del escaneo (UUID).",
    created_at: "Fecha y hora del escaneo (ISO 8601, UTC).",
    target_name: "Nombre del proyecto escaneado (repositorio o archivo de manifiesto).",
    source: "Origen del escaneo: github, upload o directory.",
    commit_sha: "Commit analizado cuando el origen es un repositorio.",
    risk: "Semáforo de riesgo global: red, yellow o green.",
    summary_json: "Resumen del escaneo (conteos por severidad y riesgo) en JSON.",
    report_json: "Reporte completo (dependencias, vulnerabilidades y remediaciones) en JSON.",
    owner: 'Dueño del escaneo: "user:<id>" o "anon:<sesión>".',
    private: "1 si proviene de un repositorio privado (solo lo ve su dueño); 0 si no.",
  },
  cache: {
    key: "Clave de la entrada (fuente y consulta).",
    value: "Respuesta almacenada.",
    expires_at: "Expiración en milisegundos desde época Unix.",
  },
  users: {
    id: "Identificador del usuario (UUID).",
    email: "Correo electrónico informado por el proveedor.",
    name: "Nombre visible.",
    avatar_url: "URL de la foto de perfil.",
    created_at: "Fecha de registro (ISO 8601, UTC).",
  },
  identities: {
    provider: "Proveedor de identidad: google o github.",
    provider_user_id: "Identificador del usuario dentro del proveedor.",
    user_id: "Usuario de DepScan al que pertenece la identidad.",
    login: "Nombre de usuario en el proveedor (p. ej., login de GitHub).",
    email: "Correo informado por el proveedor.",
    access_token_enc: "Token de acceso cifrado con AES-256-GCM (solo GitHub, para leer repositorios).",
    scopes: "Permisos OAuth concedidos.",
    updated_at: "Última actualización (ISO 8601, UTC).",
  },
  sessions: {
    id: "Identificador aleatorio de la sesión (valor de la cookie).",
    user_id: "Usuario autenticado; NULL si la sesión es anónima.",
    created_at: "Creación en milisegundos desde época Unix.",
    expires_at: "Expiración en milisegundos desde época Unix.",
    data: "Datos auxiliares de la sesión en JSON (p. ej., estado OAuth).",
  },
  consents: {
    user_id: "Usuario titular del consentimiento (se borra con la cuenta).",
    kind: "Tipo de consentimiento: analytics (estadísticas de uso).",
    granted: "1 si lo otorgó; 0 si lo rechazó o retiró.",
    policy_version: "Versión de la política de privacidad aceptada; si cambia, se vuelve a preguntar.",
    updated_at: "Fecha de la última respuesta (ISO 8601, UTC).",
  },
  admin_audit: {
    at: "Fecha y hora del acceso (ISO 8601, UTC).",
    admin_user_id: "Administrador que consultó.",
    action: "Acción realizada (p. ej., metrics).",
    target: "Recurso consultado (ruta).",
  },
  metrics_minute: {
    t: "Inicio del minuto (ms desde 1970, UTC).",
    requests: "Peticiones HTTP atendidas.",
    errors_4xx: "Respuestas 4xx (errores del cliente).",
    errors_5xx: "Respuestas 5xx (errores del servidor).",
    p50: "Latencia mediana (ms).",
    p95: "Latencia percentil 95 (ms).",
    p99: "Latencia percentil 99 (ms).",
    scans: "Escaneos completados.",
    cache_hits: "Aciertos de caché.",
    cache_misses: "Fallos de caché.",
    rss_mb: "Memoria residente del proceso (MB).",
    cpu_pct: "Uso de CPU del proceso (%).",
    by_route_json: "Peticiones por ruta (método y patrón, nunca la URL concreta) en JSON.",
    by_status_json: "Peticiones por clase de código HTTP (2xx, 4xx, 5xx, 429) en JSON.",
  },
  source_calls: {
    t: "Inicio del minuto (ms, UTC).",
    source: "Fuente externa: osv, nvd o registry.",
    calls: "Llamadas realizadas.",
    errors: "Llamadas fallidas.",
    rate_limited: "Respuestas 429 (límite de uso de la fuente).",
    total_ms: "Suma de latencias (ms) para calcular la media.",
    max_ms: "Latencia máxima (ms).",
    cache_hits: "Aciertos de caché de esa fuente.",
    cache_misses: "Fallos de caché de esa fuente.",
  },
  scan_events: {
    id: "Identificador del escaneo.",
    at: "Fecha y hora (ms, UTC).",
    client: "Cliente que lo pidió: web, api, cli o vscode.",
    source: "Origen: upload o github.",
    failed: "1 si el escaneo falló.",
    ecosystems_json: "Dependencias por ecosistema en JSON.",
    deps_total: "Dependencias analizadas.",
    deps_direct: "Dependencias directas.",
    deps_vulnerable: "Dependencias con vulnerabilidades.",
    duration_ms: "Duración total (ms).",
    stages_json: "Duración de cada etapa del motor (ms) en JSON.",
    risk: "Semáforo del resultado: red, yellow o green.",
    by_severity_json: "Hallazgos por severidad en JSON.",
    fix_json: "Hallazgos con versión segura, sin corrección o desconocidos, en JSON.",
    major_bumps: "Hallazgos cuya corrección cambia la versión mayor.",
    minor_bumps: "Hallazgos corregibles sin cambiar la versión mayor.",
    kev: "Vulnerabilidades explotadas activamente (CISA KEV).",
    malware: "Paquetes maliciosos detectados.",
    exploits: "Vulnerabilidades con exploit público.",
    alerts: "Alertas de salud.",
    target_hash: "Seudónimo HMAC del par dueño-proyecto (no permite recuperar el nombre).",
  },
  finding_stats: {
    day: "Día (AAAA-MM-DD, UTC).",
    target_hash: "Seudónimo HMAC del proyecto.",
    ecosystem: "Ecosistema del paquete.",
    package: "Nombre del paquete vulnerable (dato público del registro).",
    vuln_id: "Identificador de la vulnerabilidad (CVE, GHSA…).",
    severity: "Severidad.",
    cvss: "Puntuación CVSS.",
    epss: "Probabilidad de explotación EPSS (0–1).",
    kev: "1 si está en CISA KEV.",
    malware: "1 si es un paquete malicioso (aviso MAL-).",
    exploit: "1 si existe un exploit público.",
    published: "Fecha de publicación de la vulnerabilidad.",
  },
  alert_stats: {
    day: "Día (AAAA-MM-DD, UTC).",
    kind: "Tipo de alerta: deprecated, yanked, eol, malware, license…",
    product: "Producto o paquete afectado (dato público).",
    count: "Alertas de ese tipo en el día.",
  },
  db_stats_daily: {
    day: "Día de la foto (AAAA-MM-DD, UTC).",
    tbl: "Nombre de la tabla.",
    rows: "Número de filas.",
    bytes: "Tamaño aproximado en bytes (si SQLite lo informa).",
  },
  feature_events: {
    at: "Fecha y hora (ms, UTC).",
    actor: "Seudónimo HMAC del usuario (no permite recuperar su identidad).",
    event: "Función usada, de una lista cerrada (p. ej. compare, export_pdf).",
    client: "Cliente: web, api, cli o vscode.",
  },
  extension_events: {
    day: "Día (AAAA-MM-DD, UTC).",
    event: "Evento de una lista cerrada: scan, quick_fix o fix_all.",
    count: "Veces que ocurrió ese día (suma de todas las instalaciones; no identifica a nadie).",
  },
};

// Crea el esquema con las migraciones reales y lo inspecciona con una conexión de solo lectura.
const dir = mkdtempSync(join(tmpdir(), "depscan-dd-"));
new Database(dir).close();
const db = new DatabaseSync(join(dir, "depscan.db"), { readOnly: true });

const version = db.prepare("PRAGMA user_version").get().user_version;
const tablas = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid")
  .all()
  .map((r) => r.name);

const celda = (s) => String(s ?? "").replace(/\|/g, "\\|");
const faltantes = [];
const out = [
  "# Diccionario de datos – DepScan",
  "",
  "> Archivo generado automáticamente por `scripts/diccionario-datos.js` (workflow *Diccionario de datos*). No editar a mano:",
  "> las descripciones se mantienen en el script y la estructura se lee del esquema real de SQLite.",
  "",
  `- **Motor:** SQLite (módulo nativo \`node:sqlite\`), archivo \`$DATA_DIR/depscan.db\``,
  `- **Versión del esquema (PRAGMA user_version):** ${version}`,
  `- **Tablas:** ${tablas.length}`,
  "",
  "## Resumen",
  "",
  "| Tabla | Descripción | Columnas |",
  "|---|---|---|",
];
const columnasDe = (t) => db.prepare(`PRAGMA table_info("${t}")`).all();
for (const t of tablas) out.push(`| [${t}](#${t}) | ${celda(TABLAS[t])} | ${columnasDe(t).length} |`);

for (const t of tablas) {
  if (!TABLAS[t]) faltantes.push(t);
  const fks = db.prepare(`PRAGMA foreign_key_list("${t}")`).all();
  const fkDe = Object.fromEntries(fks.map((f) => [f.from, `${f.table}(${f.to}) ON DELETE ${f.on_delete}`]));
  out.push("", `## ${t}`, "", TABLAS[t] ?? "_Sin descripción._", "");
  out.push("| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |", "|---|---|---|---|---|---|");
  for (const c of columnasDe(t)) {
    const clave = [c.pk ? "PK" : "", fkDe[c.name] ? `FK → ${fkDe[c.name]}` : ""].filter(Boolean).join(", ");
    const desc = COLUMNAS[t]?.[c.name];
    if (!desc) faltantes.push(`${t}.${c.name}`);
    out.push(
      `| ${c.name} | ${c.type} | ${c.notnull || c.pk ? "No" : "Sí"} | ${celda(c.dflt_value ?? "")} | ${celda(clave)} | ${celda(desc ?? "_Sin descripción._")} |`,
    );
  }
  const indices = db
    .prepare(`PRAGMA index_list("${t}")`)
    .all()
    .filter((i) => i.origin === "c");
  if (indices.length) {
    out.push("", "**Índices**", "", "| Índice | Columnas | Único |", "|---|---|---|");
    for (const i of indices) {
      const cols = db
        .prepare(`PRAGMA index_xinfo("${i.name}")`)
        .all()
        .filter((x) => x.key)
        .map((x) => x.name + (x.desc ? " DESC" : ""));
      out.push(`| ${i.name} | ${cols.join(", ")} | ${i.unique ? "Sí" : "No"} |`);
    }
  }
}

out.push("", "## Relaciones", "", "```mermaid", "erDiagram");
for (const t of tablas) {
  for (const f of db.prepare(`PRAGMA foreign_key_list("${t}")`).all()) {
    out.push(`  ${f.table} ||--o{ ${t} : "${f.from}"`);
  }
}
out.push("```", "");
db.close();
rmSync(dir, { recursive: true, force: true });

writeFileSync(SALIDA, out.join("\n"));
console.log(`Diccionario escrito en ${SALIDA} (${tablas.length} tablas, esquema v${version}).`);
if (faltantes.length) {
  console.error(`Faltan descripciones en scripts/diccionario-datos.js: ${faltantes.join(", ")}`);
  process.exit(1);
}
