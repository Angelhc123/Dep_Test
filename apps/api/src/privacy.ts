import type { FastifyInstance } from "fastify";
import { SESSION_COOKIE, type AuthContext } from "./auth/routes.js";
import type { ConsentKind } from "./db.js";

/**
 * Versión de la política de privacidad vigente (apps/web/src/pages/Privacy.tsx).
 * Si cambia, el consentimiento dado con una versión anterior deja de valer.
 */
export const PRIVACY_POLICY_VERSION = "2026-12-13";

const CONSENT_KINDS: ConsentKind[] = ["analytics"];

/**
 * Anonimiza una IP para los logs: IPv4 → último octeto a 0; IPv6 → se conservan los
 * primeros 3 grupos (/48). Así no identifica a una persona, pero sirve para detectar abusos
 * por red. Ley 29733: minimización de datos.
 */
export function anonymizeIp(ip: string | undefined): string | undefined {
  if (!ip) return ip;
  const v4 = ip.replace(/^::ffff:/, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return v4.replace(/\.\d{1,3}$/, ".0");
  if (ip.includes(":")) {
    const groups = ip.split("::")[0]!.split(":").filter(Boolean).slice(0, 3);
    return `${groups.join(":")}::`;
  }
  return "anon";
}

/**
 * Derechos del titular de los datos (Ley 29733, derechos ARCO):
 * - GET    /api/me/export  → acceso: descarga de todos sus datos (sin tokens).
 * - DELETE /api/me         → cancelación: borra la cuenta, identidades, sesiones, consentimientos y escaneos.
 * - GET    /api/me/consent → consentimientos vigentes.
 * - PUT    /api/me/consent → otorgar o retirar (oposición) el consentimiento para analíticas.
 */
export async function registerPrivacy(app: FastifyInstance, ctx: AuthContext): Promise<void> {
  const { db } = ctx;

  app.get("/api/me/export", async (req, reply) => {
    if (!req.user) return reply.status(401).send({ error: "Inicia sesión primero" });
    const data = db.exportUser(req.user.id);
    if (!data) return reply.status(404).send({ error: "Usuario no encontrado" });
    return reply
      .header("Cache-Control", "no-store")
      .header(
        "Content-Disposition",
        `attachment; filename="depscan-mis-datos-${data.exportedAt.slice(0, 10)}.json"`,
      )
      .send(data);
  });

  app.delete("/api/me", async (req, reply) => {
    if (!req.user) return reply.status(401).send({ error: "Inicia sesión primero" });
    const { scans } = db.deleteUser(req.user.id);
    req.log.info({ event: "account_deleted", scans }, "cuenta eliminada a pedido del titular");
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.status(204).send();
  });

  app.get("/api/me/consent", async (req, reply) => {
    if (!req.user) return reply.status(401).send({ error: "Inicia sesión primero" });
    const consents = db.getConsents(req.user.id);
    return {
      policyVersion: PRIVACY_POLICY_VERSION,
      consents: CONSENT_KINDS.map((kind) => {
        const c = consents.find((x) => x.kind === kind);
        // Un consentimiento dado con otra versión de la política no vale: se vuelve a preguntar.
        const valid = c && c.policyVersion === PRIVACY_POLICY_VERSION;
        return { kind, granted: valid ? c.granted : null, updatedAt: c?.updatedAt ?? null };
      }),
    };
  });

  app.put<{ Body: { kind: ConsentKind; granted: boolean } }>(
    "/api/me/consent",
    {
      schema: {
        body: {
          type: "object",
          required: ["kind", "granted"],
          additionalProperties: false,
          properties: { kind: { type: "string", enum: CONSENT_KINDS }, granted: { type: "boolean" } },
        },
      },
    },
    async (req, reply) => {
      if (!req.user) return reply.status(401).send({ error: "Inicia sesión primero" });
      return db.setConsent(req.user.id, req.body.kind, req.body.granted, PRIVACY_POLICY_VERSION);
    },
  );
}
