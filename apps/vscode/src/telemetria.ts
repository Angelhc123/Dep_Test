// Telemetría opcional de la extensión. Solo cuenta escaneos y correcciones aplicadas, y los envía
// agrupados (como mucho uno por minuto) a POST /api/telemetry/extension. Nunca envía rutas,
// nombres de paquetes, vulnerabilidades ni identificadores del equipo o del usuario.
// No envía nada si la telemetría de VS Code está desactivada (vscode.env.isTelemetryEnabled),
// si el usuario la apaga en depscan.telemetry o si la URL está vacía.

export type EventoExtension = "scan" | "quick_fix" | "fix_all";

export interface OpcionesTelemetria {
  /** true solo si VS Code y la configuración de DepScan permiten enviar. Se consulta en cada envío. */
  habilitada: () => boolean;
  /** URL base del servidor de DepScan (vacía = no enviar). */
  url: () => string;
  enviar?: typeof fetch;
  /** Intervalo entre envíos, en ms. */
  intervalo?: number;
}

const MAXIMO = 1000;

export class Telemetria {
  private pendientes: Partial<Record<EventoExtension, number>> = {};
  private temporizador: ReturnType<typeof setInterval> | undefined;
  private readonly enviar: typeof fetch;

  constructor(private readonly opciones: OpcionesTelemetria) {
    this.enviar = opciones.enviar ?? fetch;
  }

  /** Empieza a enviar periódicamente. */
  iniciar(): void {
    this.temporizador ??= setInterval(() => void this.vaciar(), this.opciones.intervalo ?? 60_000);
    this.temporizador.unref?.();
  }

  registrar(evento: EventoExtension, n = 1): void {
    // Si el usuario no la permite, ni siquiera se acumula.
    if (!this.opciones.habilitada()) return;
    this.pendientes[evento] = Math.min(MAXIMO, (this.pendientes[evento] ?? 0) + n);
  }

  /** Descarta lo acumulado (por ejemplo, al apagar la telemetría). */
  descartar(): void {
    this.pendientes = {};
  }

  /** Envía lo acumulado. Los errores de red se ignoran: la telemetría nunca molesta al usuario. */
  async vaciar(): Promise<boolean> {
    const eventos = this.pendientes;
    const base = this.opciones.url().trim().replace(/\/+$/, "");
    if (!Object.keys(eventos).length) return false;
    if (!this.opciones.habilitada() || !/^https?:\/\//.test(base)) {
      this.descartar();
      return false;
    }
    this.pendientes = {};
    try {
      const r = await this.enviar(`${base}/api/telemetry/extension`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-depscan-client": "vscode" },
        body: JSON.stringify({ events: eventos }),
        signal: AbortSignal.timeout(5000),
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  async dispose(): Promise<void> {
    if (this.temporizador) clearInterval(this.temporizador);
    this.temporizador = undefined;
    await this.vaciar();
  }
}
