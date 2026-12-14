import { describe, expect, it, vi } from "vitest";
import { Telemetria } from "../../src/telemetria.js";

const servidor = () => {
  const llamadas: { url: string; body: unknown; headers: Record<string, string> }[] = [];
  const enviar = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    llamadas.push({
      url: String(url),
      body: JSON.parse(String(init?.body)),
      headers: init?.headers as Record<string, string>,
    });
    return new Response(null, { status: 204 });
  });
  return { llamadas, enviar: enviar as unknown as typeof fetch };
};

describe("Telemetría opcional de la extensión", () => {
  it("agrupa los conteos y los envía en una sola petición, sin datos del proyecto", async () => {
    const s = servidor();
    const t = new Telemetria({
      habilitada: () => true,
      url: () => "https://depscan.test/",
      enviar: s.enviar,
    });
    t.registrar("scan");
    t.registrar("scan");
    t.registrar("quick_fix", 3);
    expect(await t.vaciar()).toBe(true);
    expect(s.llamadas).toEqual([
      {
        url: "https://depscan.test/api/telemetry/extension",
        body: { events: { scan: 2, quick_fix: 3 } },
        headers: { "content-type": "application/json", "x-depscan-client": "vscode" },
      },
    ]);
    // Ya enviado: nada pendiente.
    expect(await t.vaciar()).toBe(false);
    expect(s.llamadas).toHaveLength(1);
  });

  it("con la telemetría de VS Code apagada no acumula ni envía nada", async () => {
    const s = servidor();
    let activa = false;
    const t = new Telemetria({
      habilitada: () => activa,
      url: () => "https://depscan.test",
      enviar: s.enviar,
    });
    t.registrar("scan");
    activa = true;
    expect(await t.vaciar()).toBe(false);

    // Si se apaga entre el registro y el envío, lo acumulado se descarta.
    t.registrar("fix_all");
    activa = false;
    expect(await t.vaciar()).toBe(false);
    activa = true;
    expect(await t.vaciar()).toBe(false);
    expect(s.enviar).not.toHaveBeenCalled();
  });

  it("sin URL válida no envía; los errores de red no se propagan", async () => {
    const s = servidor();
    const sinUrl = new Telemetria({ habilitada: () => true, url: () => "", enviar: s.enviar });
    sinUrl.registrar("scan");
    expect(await sinUrl.vaciar()).toBe(false);
    expect(s.enviar).not.toHaveBeenCalled();

    const caida = new Telemetria({
      habilitada: () => true,
      url: () => "https://depscan.test",
      enviar: (async () => {
        throw new Error("sin red");
      }) as unknown as typeof fetch,
    });
    caida.registrar("scan");
    await expect(caida.vaciar()).resolves.toBe(false);
  });

  it("limita cada conteo al máximo que acepta el servidor y envía lo pendiente al cerrar", async () => {
    const s = servidor();
    const t = new Telemetria({ habilitada: () => true, url: () => "https://depscan.test", enviar: s.enviar });
    t.iniciar();
    t.registrar("quick_fix", 5000);
    await t.dispose();
    expect(s.llamadas[0]!.body).toEqual({ events: { quick_fix: 1000 } });
  });
});
