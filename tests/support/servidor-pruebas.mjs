// Levanta DepScan completo (API Fastify + SQLite + interfaz web compilada) igual
// que en producción, pero con OSV y los registros simulados. Lo usan las pruebas
// de sistema, de interfaz (Playwright) y de aceptación (BDD).
//
//   npm run build && node tests/support/servidor-pruebas.mjs   → http://127.0.0.1:4321
//
// Variables: PORT (4321), DATA_DIR (carpeta temporal nueva), SCAN_RATE_LIMIT (20),
// METRICS_TOKEN (protege /api/metrics y /metrics con Bearer, como en producción).
// TEST_ADMIN_EMAIL + TEST_ADMIN_TOKEN (opcionales): crean una sesión de administrador
// ya iniciada (sin pasar por OAuth real) para que Playwright pueda ver "Estado".
// Solo existe en este arnés de pruebas: nunca se usa para levantar el servidor real.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../../apps/api/dist/app.js";
import { sha256 } from "../../apps/api/dist/auth/crypto.js";
import { loadConfig } from "../../apps/api/dist/config.js";
import { Database } from "../../apps/api/dist/db.js";
import { fuentesSimuladas } from "./datos-prueba.mjs";

const port = Number(process.env.PORT ?? 4321);
const dataDir = process.env.DATA_DIR ?? mkdtempSync(join(tmpdir(), "depscan-e2e-"));
const config = {
  ...loadConfig({}),
  port,
  host: "127.0.0.1",
  dataDir,
  webDist: fileURLToPath(new URL("../../apps/web/dist", import.meta.url)),
  scanRateLimit: Number(process.env.SCAN_RATE_LIMIT ?? 20),
  logLevel: process.env.LOG_LEVEL ?? "warn",
  sessionSecret: "secreto-solo-para-pruebas",
  metricsToken: process.env.METRICS_TOKEN || undefined,
};

const { TEST_ADMIN_EMAIL, TEST_ADMIN_TOKEN } = process.env;
if (TEST_ADMIN_EMAIL && TEST_ADMIN_TOKEN) {
  const seed = new Database(dataDir);
  const admin = seed.createUser({
    email: TEST_ADMIN_EMAIL,
    name: "Administrador de prueba",
    avatarUrl: null,
  });
  seed.createSession(sha256(TEST_ADMIN_TOKEN), admin.id, 24 * 3600_000);
  seed.close();
  config.adminEmails = [TEST_ADMIN_EMAIL.toLowerCase()];
}

const app = await buildApp({ config, sources: fuentesSimuladas });
await app.listen({ port, host: config.host });
console.log(`servidor de pruebas listo en http://127.0.0.1:${port} (datos: ${config.dataDir})`);

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => app.close().then(() => process.exit(0)));
}
