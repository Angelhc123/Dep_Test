import { Card } from "../components/ui";
import { api } from "../lib/api";
import { useConsent, useMe, useSetConsent } from "../lib/auth";

/** Versión de la política: debe coincidir con PRIVACY_POLICY_VERSION en apps/api/src/privacy.ts. */
const POLICY_VERSION = "2026-12-13";

const DATOS: [string, string, string][] = [
  [
    "Cuenta",
    "Correo, nombre y foto del proveedor con el que inicias sesión (GitHub o Google).",
    "Mientras exista la cuenta",
  ],
  [
    "Conexión con GitHub",
    "Usuario de GitHub y un token cifrado (AES-256-GCM) para leer tus repos si lo autorizas. El token nunca se muestra ni aparece en los registros.",
    "Hasta que desconectes GitHub o borres la cuenta",
  ],
  [
    "Sesión",
    "Una cookie HttpOnly con un identificador aleatorio; en el servidor solo se guarda su hash.",
    "30 días",
  ],
  [
    "Escaneos",
    "El reporte de cada escaneo (dependencias y vulnerabilidades) para tu historial. Los de repos privados solo los ves tú.",
    "Con cuenta: hasta que los borres. Sin cuenta: 30 días",
  ],
  [
    "Registros técnicos",
    "Método, ruta, código de respuesta y duración de cada petición, con la IP anonimizada (último octeto en 0). Sin cookies ni tokens.",
    "Según el proveedor de alojamiento",
  ],
  [
    "Telemetría",
    "Solo contadores agregados (peticiones, escaneos, caché). No identifica a nadie y solo la ve el administrador; cada consulta suya queda registrada.",
    "Agregada; la auditoría, 1 año",
  ],
];

/** Política de privacidad (Ley N.° 29733 de Protección de Datos Personales y su Reglamento). */
export function Privacy() {
  const me = useMe();
  const logged = Boolean(me.data?.user);
  const consent = useConsent(logged);
  const setConsent = useSetConsent();
  const analytics = consent.data?.consents.find((c) => c.kind === "analytics")?.granted ?? null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Privacidad</h1>
        <p className="mt-1 text-zinc-600 dark:text-zinc-400">
          Qué datos personales trata depscan, para qué, cuánto tiempo y cómo ejercer tus derechos, conforme a
          la Ley N.° 29733 de Protección de Datos Personales del Perú y su Reglamento. Versión{" "}
          {POLICY_VERSION}.
        </p>
      </div>

      <Card>
        <h2 className="mb-3 font-semibold">Qué datos tratamos</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-zinc-500">
              <tr>
                <th className="py-1 pr-3">Dato</th>
                <th className="py-1 pr-3">Qué es</th>
                <th className="py-1">Cuánto se guarda</th>
              </tr>
            </thead>
            <tbody>
              {DATOS.map(([dato, que, plazo]) => (
                <tr key={dato} className="border-t border-zinc-200 align-top dark:border-zinc-800">
                  <td className="py-2 pr-3 font-medium">{dato}</td>
                  <td className="py-2 pr-3">{que}</td>
                  <td className="py-2 text-zinc-500">{plazo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <h2 className="mb-2 font-semibold">Para qué</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>Prestarte el servicio: escanear tus proyectos y guardar tu historial.</li>
          <li>Seguridad: detectar abusos y mantener el servicio disponible.</li>
          <li>Mejorar el producto con estadísticas de uso, solo si das tu consentimiento.</li>
        </ul>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          No vendemos ni cedemos tus datos. No leemos el contenido de tus escaneos para otros fines. El
          servicio se aloja en Railway, con servidores fuera del Perú (transferencia internacional de datos).
        </p>
      </Card>

      <Card>
        <h2 className="mb-2 font-semibold">Tus derechos (acceso, rectificación, cancelación y oposición)</h2>
        {logged ? (
          <div className="space-y-3 text-sm">
            <p>
              <a className="font-medium underline" href={api.exportMyDataUrl} download>
                Descargar mis datos
              </a>{" "}
              (acceso): un archivo JSON con tu cuenta, identidades vinculadas, consentimientos y escaneos.
              Nunca incluye tokens.
            </p>
            <p>
              <strong>Rectificación:</strong> tus datos se actualizan desde GitHub o Google cada vez que
              inicias sesión.
            </p>
            <p>
              <strong>Cancelación:</strong> usa «Eliminar mi cuenta» en el menú de usuario. Se borran tu
              cuenta, identidades, sesiones, consentimientos y escaneos.
            </p>
            <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="font-medium">Estadísticas de uso (oposición)</div>
              <p className="mt-1 text-zinc-600 dark:text-zinc-400">
                Estado actual: {analytics === null ? "sin responder" : analytics ? "aceptadas" : "rechazadas"}
                .
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  disabled={setConsent.isPending || analytics === true}
                  onClick={() => setConsent.mutate(true)}
                  className="rounded-lg border border-zinc-300 px-3 py-1.5 font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  Aceptar
                </button>
                <button
                  disabled={setConsent.isPending || analytics === false}
                  onClick={() => setConsent.mutate(false)}
                  className="rounded-lg border border-zinc-300 px-3 py-1.5 font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  Rechazar
                </button>
              </div>
            </div>
          </div>
        ) : (
          <p className="text-sm">
            Sin cuenta, depscan solo guarda tus escaneos 30 días asociados a una cookie de sesión anónima.{" "}
            <a className="underline" href="#/login">
              Inicia sesión
            </a>{" "}
            para descargar o borrar tus datos.
          </p>
        )}
      </Card>
    </div>
  );
}
