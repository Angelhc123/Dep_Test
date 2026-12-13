// Genera evidencia de telemetría reproducible para la presentación de calidad.
//
//   npm run build && node scripts/telemetria-demo.mjs [minutos=5] [--mantener]
//
// Con --mantener el servidor sigue levantado al terminar, con una sesión de
// administrador para ver la página Estado (la URL y la cookie se muestran al final).
//
// 1. Levanta DepScan completo (tests/support/servidor-pruebas.mjs: API + SQLite +
//    web, con OSV simulado) en un puerto libre.
// 2. Simula uso real durante N minutos: escaneos de 3 proyectos de ejemplo,
//    consultas de historial y salud, y peticiones inválidas (400/404).
// 3. Cada 10 s lee GET /api/metrics y guarda la muestra.
// 4. Escribe docs/presentacion/datos/telemetria-demo.json (muestras + snapshot
//    final con la serie por minuto) y /metrics en formato Prometheus.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";

const MINUTOS = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 5);
const MANTENER = process.argv.includes("--mantener");
const METRICS_TOKEN = "token-demo";
const ADMIN_TOKEN = "admin-demo-token";
const auth = { authorization: `Bearer ${METRICS_TOKEN}` };
const SALIDA = "docs/presentacion/datos";

const puerto = await new Promise((r) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => r(port));
  });
});
const URL_BASE = `http://127.0.0.1:${puerto}`;
const servidor = spawn(
  process.execPath,
  ["--disable-warning=ExperimentalWarning", "tests/support/servidor-pruebas.mjs"],
  {
    env: {
      ...process.env,
      PORT: String(puerto),
      SCAN_RATE_LIMIT: "100000",
      LOG_LEVEL: "warn",
      METRICS_TOKEN,
      TEST_ADMIN_EMAIL: "admin@demo.local",
      TEST_ADMIN_TOKEN: ADMIN_TOKEN,
    },
    stdio: "inherit",
  },
);

for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${URL_BASE}/api/health`)).ok) break;
  } catch {
    /* arrancando */
  }
  if (i > 100) throw new Error("el servidor no arrancó");
  await new Promise((r) => setTimeout(r, 150));
}

const proyecto = (dir) => ({
  name: dir,
  files: readdirSync(`tests/fixtures/${dir}`).map((path) => ({
    path,
    content: readFileSync(`tests/fixtures/${dir}/${path}`, "utf8"),
  })),
});
const PROYECTOS = ["proyecto-demo", "proyecto-seguro", "proyecto-python"].map(proyecto);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

const muestras = [];
// Varias sesiones anónimas = varios dueños distintos: los rankings necesitan ≥ 5 proyectos (k-anonimato).
const cookies = Array(6).fill("");
const admin = { cookie: `depscan_sid=${ADMIN_TOKEN}` };
// El administrador acepta las estadísticas de uso: sus eventos alimentan la pestaña Usuarios.
await fetch(`${URL_BASE}/api/me/consent`, {
  method: "PUT",
  headers: { ...admin, "content-type": "application/json" },
  body: JSON.stringify({ kind: "analytics", granted: true }),
});
const EVENTOS = ["compare", "open_vulnerability", "open_remediation", "github_repos"];
const fin = Date.now() + MINUTOS * 60_000;
let ciclo = 0;

const muestreo = setInterval(async () => {
  const m = await (await fetch(`${URL_BASE}/api/metrics`, { headers: auth })).json();
  muestras.push({
    t: new Date().toISOString(),
    requests: m.http.requests,
    p95Ms: m.http.latencyMs.p95,
    scans: m.scans.total,
    errorRate: m.http.errorRate,
    sesiones: m.sessions.active,
    historial: m.history.scansStored,
  });
  process.stdout.write(
    `\r${muestras.length} muestras · ${m.http.requests} peticiones · ${m.scans.total} escaneos   `,
  );
}, 10_000);

while (Date.now() < fin) {
  ciclo++;
  // La carga varía por minuto para que la serie muestre tendencia (picos y valles).
  const minuto = Math.floor((MINUTOS * 60_000 - (fin - Date.now())) / 60_000);
  const intensidad = [1, 3, 2, 4, 2, 3, 1][minuto % 7];
  for (let k = 0; k < intensidad; k++) {
    const p = PROYECTOS[(ciclo + k) % PROYECTOS.length];
    const s = (ciclo + k) % cookies.length;
    const res = await fetch(`${URL_BASE}/api/scans`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-depscan-client": k % 3 === 2 ? "api" : "web",
        ...(cookies[s] && { cookie: cookies[s] }),
      },
      body: JSON.stringify(p),
    });
    cookies[s] ||= res.headers.get("set-cookie")?.split(";")[0] ?? "";
    await res.arrayBuffer();
  }
  // Escaneo del administrador y uso de funciones (con consentimiento).
  const mio = await fetch(`${URL_BASE}/api/scans`, {
    method: "POST",
    headers: { ...admin, "content-type": "application/json", "x-depscan-client": "web" },
    body: JSON.stringify(PROYECTOS[ciclo % PROYECTOS.length]),
  }).then((r) => r.json());
  await fetch(`${URL_BASE}/api/scans/${mio.id}/report.html`, { headers: admin }).then((r) => r.arrayBuffer());
  if (ciclo % 3 === 0)
    await fetch(`${URL_BASE}/api/scans/${mio.id}/report.pdf`, { headers: admin }).then((r) =>
      r.arrayBuffer(),
    );
  await fetch(`${URL_BASE}/api/events`, {
    method: "POST",
    headers: { ...admin, "content-type": "application/json" },
    body: JSON.stringify({ event: EVENTOS[ciclo % EVENTOS.length] }),
  });
  await fetch(`${URL_BASE}/api/scans?limit=10`, { headers: { cookie: cookies[0] } }).then((r) =>
    r.arrayBuffer(),
  );
  await fetch(`${URL_BASE}/api/health`).then((r) => r.arrayBuffer());
  if (ciclo % 4 === 0)
    await fetch(`${URL_BASE}/api/scans`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  if (ciclo % 6 === 0) await fetch(`${URL_BASE}/api/no-existe`);
  await espera(2000);
}

clearInterval(muestreo);
const final = await (await fetch(`${URL_BASE}/api/metrics?range=1h`, { headers: auth })).json();
const prometheus = await (await fetch(`${URL_BASE}/metrics`, { headers: auth })).text();
mkdirSync(SALIDA, { recursive: true });
writeFileSync(
  `${SALIDA}/telemetria-demo.json`,
  JSON.stringify({ generado: new Date().toISOString(), minutos: MINUTOS, muestras, final }, null, 2),
);
writeFileSync(`${SALIDA}/metrics-prometheus.txt`, prometheus);
console.log(
  `\nListo: ${SALIDA}/telemetria-demo.json (${muestras.length} muestras, ${final.scans.total} escaneos)`,
);
if (MANTENER) {
  console.log(
    `Servidor en ${URL_BASE}/#/estado — en el navegador, crea la cookie depscan_sid=${ADMIN_TOKEN}`,
  );
  console.log("Ctrl+C para terminar.");
} else {
  servidor.kill();
}
