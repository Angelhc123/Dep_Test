import { useConsent, useMe, useSetConsent } from "../lib/auth";

/**
 * Aviso de consentimiento para las estadísticas de uso. Solo aparece a usuarios con
 * sesión que aún no respondieron (o cuando cambió la versión de la política).
 * Las métricas técnicas agregadas no requieren consentimiento: no identifican a nadie.
 * Va en el flujo de la página, bajo la cabecera, para no tapar nunca el contenido
 * (en móvil, un aviso fijo abajo cubría el botón "Escanear").
 */
export function ConsentBanner() {
  const me = useMe();
  const logged = Boolean(me.data?.user);
  const consent = useConsent(logged);
  const setConsent = useSetConsent();
  const pending = consent.data?.consents.some((c) => c.granted === null);
  if (!logged || !pending) return null;

  return (
    <div
      role="region"
      aria-label="Consentimiento de estadísticas de uso"
      className="border-b border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 text-sm">
        <p className="flex-1">
          ¿Nos permites registrar estadísticas de uso anónimas (qué funciones usas, nunca el contenido de tus
          escaneos) para mejorar depscan? Puedes cambiarlo cuando quieras.{" "}
          <a className="underline" href="#/privacidad">
            Más información
          </a>
        </p>
        <button
          disabled={setConsent.isPending}
          onClick={() => setConsent.mutate(false)}
          className="rounded-lg border border-zinc-300 px-3 py-1.5 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          Rechazar
        </button>
        <button
          disabled={setConsent.isPending}
          onClick={() => setConsent.mutate(true)}
          className="rounded-lg bg-zinc-900 px-3 py-1.5 font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900"
        >
          Aceptar
        </button>
      </div>
    </div>
  );
}
