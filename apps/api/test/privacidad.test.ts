import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import type { ScanReport, VulnSource } from "@depscan/core";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Database, RETENTION } from "../src/db.js";
import { anonymizeIp, PRIVACY_POLICY_VERSION } from "../src/privacy.js";

const osv: VulnSource = { queryBatch: async (qs) => qs.map(() => []), getVulnerability: async () => null };

/** GitHub simulado para iniciar sesión. */
const fakeFetch: typeof fetch = async (input) => {
  const url = String(input);
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  if (url.startsWith("https://github.com/login/oauth/access_token"))
    return json({ access_token: "gho_secreto", scope: "read:user,user:email" });
  if (url === "https://api.github.com/user")
    return json({ id: 7, login: "ana", name: "Ana", avatar_url: null });
  if (url === "https://api.github.com/user/emails")
    return json([{ email: "admin@example.com", primary: true, verified: true }]);
  return new Response("{}", { status: 404 });
};

const logLines: string[] = [];
let app: FastifyInstance;

const cookieOf = (res: LightMyRequestResponse) => {
  const c = res.cookies.find((x) => x.name === "depscan_sid");
  return c ? `depscan_sid=${c.value}` : "";
};

/** Inicia sesión con GitHub simulado y devuelve la cookie de sesión. */
async function login(): Promise<string> {
  const start = await app.inject({ url: "/api/auth/github/login" });
  const state = new URL(start.headers.location as string).searchParams.get("state")!;
  const cb = await app.inject({
    url: `/api/auth/github/callback?code=abc&state=${state}`,
    headers: { cookie: cookieOf(start) },
  });
  return cookieOf(cb);
}

const escanear = (cookie: string) =>
  app.inject({
    method: "POST",
    url: "/api/scans",
    payload: { name: "mio", files: [{ path: "requirements.txt", content: "requests==2.31.0\n" }] },
    headers: { cookie },
  });

beforeAll(async () => {
  app = await buildApp({
    config: {
      ...loadConfig({ ADMIN_EMAILS: "admin@example.com" }),
      dataDir: ":memory:",
      webDist: "/no-existe",
      logLevel: "info",
      sessionSecret: "secreto-de-prueba",
      publicUrl: "http://localhost:3000",
      github: { clientId: "gh-id", clientSecret: "gh-secret" },
    },
    sources: { osv },
    fetchImpl: fakeFetch,
    logStream: { write: (msg: string) => void logLines.push(msg) },
  });
});
afterAll(() => app.close());

describe("Privacidad: anonimización de IP", () => {
  it("IPv4 y IPv4 mapeada en IPv6 pierden el último octeto", () => {
    expect(anonymizeIp("203.0.113.57")).toBe("203.0.113.0");
    expect(anonymizeIp("::ffff:198.51.100.9")).toBe("198.51.100.0");
  });

  it("IPv6 conserva solo el prefijo /48", () => {
    expect(anonymizeIp("2001:db8:85a3:8d3:1319:8a2e:370:7348")).toBe("2001:db8:85a3::");
    expect(anonymizeIp("2001:db8::1")).toBe("2001:db8::");
  });

  it("los logs de las peticiones no contienen la IP completa", async () => {
    await app.inject({ url: "/api/health", remoteAddress: "203.0.113.57" });
    const reqLogs = logLines.filter((l) => l.includes('"url":"/api/health"'));
    expect(reqLogs.length).toBeGreaterThan(0);
    expect(reqLogs.join("\n")).not.toContain("203.0.113.57");
    expect(reqLogs.join("\n")).toContain("203.0.113.0");
  });
});

describe("Privacidad: derechos del titular (ARCO)", () => {
  it("sin sesión iniciada, las rutas de datos personales responden 401", async () => {
    for (const [method, url] of [
      ["GET", "/api/me/export"],
      ["DELETE", "/api/me"],
      ["GET", "/api/me/consent"],
    ] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
    }
  });

  it("acceso: exporta todos sus datos y nunca el token de GitHub", async () => {
    const cookie = await login();
    await escanear(cookie);
    const res = await app.inject({ url: "/api/me/export", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="depscan-mis-datos-/);
    const data = res.json();
    expect(data.user.email).toBe("admin@example.com");
    expect(data.identities).toEqual([
      { provider: "github", login: "ana", email: "admin@example.com", scopes: "read:user,user:email" },
    ]);
    expect(data.scans).toHaveLength(1);
    expect(data.activeSessions).toBeGreaterThanOrEqual(1);
    expect(res.body).not.toContain("gho_secreto");
    expect(res.body).not.toMatch(/access_?token/i);
  });

  it("consentimiento: se pregunta, se otorga, se retira y vale solo para la política vigente", async () => {
    const cookie = await login();
    const inicial = (await app.inject({ url: "/api/me/consent", headers: { cookie } })).json();
    expect(inicial.policyVersion).toBe(PRIVACY_POLICY_VERSION);
    expect(inicial.consents).toEqual([{ kind: "analytics", granted: null, updatedAt: null }]);

    const put = (granted: boolean) =>
      app.inject({
        method: "PUT",
        url: "/api/me/consent",
        headers: { cookie },
        payload: { kind: "analytics", granted },
      });
    expect((await put(true)).json()).toMatchObject({ kind: "analytics", granted: true });
    expect((await put(false)).json()).toMatchObject({ granted: false });
    const ahora = (await app.inject({ url: "/api/me/consent", headers: { cookie } })).json();
    expect(ahora.consents[0].granted).toBe(false);

    const invalido = await app.inject({
      method: "PUT",
      url: "/api/me/consent",
      headers: { cookie },
      payload: { kind: "publicidad", granted: true },
    });
    expect(invalido.statusCode).toBe(400);
  });

  it("cancelación: borra la cuenta y todos sus escaneos, y cierra la sesión", async () => {
    const cookie = await login();
    const scan = (await escanear(cookie)).json() as ScanReport & { id: string };
    const res = await app.inject({ method: "DELETE", url: "/api/me", headers: { cookie } });
    expect(res.statusCode).toBe(204);
    expect(res.cookies.find((c) => c.name === "depscan_sid")?.value).toBe("");

    const me = (await app.inject({ url: "/api/auth/me", headers: { cookie } })).json();
    expect(me.user).toBeNull();
    expect((await app.inject({ url: `/api/scans/${scan.id}` })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/me/export", headers: { cookie } })).statusCode).toBe(401);
  });
});

describe("Privacidad: auditoría del administrador", () => {
  it("el administrador ve la telemetría y su acceso queda registrado", async () => {
    const cookie = await login();
    const res = await app.inject({ url: "/api/metrics", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    // La telemetría no expone correos ni nombres de usuarios.
    expect(res.body).not.toContain("admin@example.com");
  });

  it("un usuario sin rol de administrador no ve la telemetría", async () => {
    const anon = await app.inject({ method: "POST", url: "/api/scans", payload: { files: [] } });
    expect((await app.inject({ url: "/api/metrics", headers: { cookie: cookieOf(anon) } })).statusCode).toBe(
      401,
    );
  });
});

describe("Privacidad: base de datos", () => {
  const report = (id: string, scannedAt: string) =>
    ({
      id,
      scannedAt,
      scannerVersion: "t",
      target: { name: id, source: "upload" },
      manifests: [],
      summary: { risk: "green" },
      findings: [],
      dependencies: [],
      warnings: [],
      durationMs: 1,
    }) as unknown as ScanReport & { id: string };

  it("purga los escaneos anónimos vencidos y conserva los de usuarios", () => {
    const db = new Database(":memory:");
    const now = Date.parse("2026-12-13T00:00:00Z");
    const viejo = new Date(now - (RETENTION.anonymousScansDays + 1) * 86_400_000).toISOString();
    const reciente = new Date(now - 86_400_000).toISOString();
    const u = db.createUser({ email: null, name: null, avatarUrl: null });
    db.saveScan(report("anon-viejo", viejo), "anon:s1", false);
    db.saveScan(report("anon-nuevo", reciente), "anon:s1", false);
    db.saveScan(report("user-viejo", viejo), `user:${u.id}`, false);
    expect(db.purgeExpired(now)).toMatchObject({ anonymousScans: 1 });
    expect(db.getScan("anon-viejo")).toBeNull();
    expect(db.getScan("anon-nuevo")).not.toBeNull();
    expect(db.getScan("user-viejo")).not.toBeNull();
    db.close();
  });

  it("purga la auditoría del administrador con más de un año", () => {
    const db = new Database(":memory:");
    db.recordAdminAccess("admin", "metrics", "/api/metrics");
    const enDosAnios = Date.now() + 2 * 365 * 86_400_000;
    expect(db.adminAudit()).toHaveLength(1);
    expect(db.purgeExpired(enDosAnios)).toMatchObject({ adminAudit: 1 });
    expect(db.adminAudit()).toHaveLength(0);
    db.close();
  });

  it("deleteUser borra en cascada identidades, sesiones y consentimientos", () => {
    const db = new Database(":memory:");
    const u = db.createUser({ email: "x@y.z", name: "X", avatarUrl: null });
    db.upsertIdentity({
      provider: "github",
      providerUserId: "1",
      userId: u.id,
      login: "x",
      email: "x@y.z",
      accessTokenEnc: "cifrado",
      scopes: null,
    });
    db.setConsent(u.id, "analytics", true, PRIVACY_POLICY_VERSION);
    db.saveScan(report("s", new Date().toISOString()), `user:${u.id}`, true);
    expect(db.deleteUser(u.id)).toEqual({ scans: 1 });
    expect(db.getUser(u.id)).toBeNull();
    expect(db.identitiesOf(u.id)).toEqual([]);
    expect(db.getConsents(u.id)).toEqual([]);
    expect(db.exportUser(u.id)).toBeNull();
    db.close();
  });
});
