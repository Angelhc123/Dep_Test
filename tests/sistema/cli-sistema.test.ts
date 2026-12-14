// PRUEBAS DE SISTEMA de la CLI: se ejecuta el binario compilado como lo haría
// un usuario o un pipeline de CI y se verifican salida y códigos de salida.
import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "apps/cli/dist/index.js", ...args], {
    encoding: "utf8",
  });

describe("Sistema: CLI", () => {
  it("--help muestra el uso y termina con código 0", () => {
    const out = execFileSync(process.execPath, ["apps/cli/dist/index.js", "--help"], { encoding: "utf8" });
    expect(out).toContain("Uso:");
    expect(out).toContain("--fail-on");
  });

  it("un formato no válido termina con error y código distinto de 0", () => {
    const r = cli("--format", "xml", "tests/fixtures/proyecto-seguro");
    expect(r.status).not.toBe(0);
    expect(r.stderr + r.stdout).toContain("Formato no válido");
  });

  it("rechaza --output fuera de la carpeta actual (path traversal)", () => {
    const r = cli("--output", "../../fuera.html", "--format", "html", "tests/sistema");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--output debe estar dentro de la carpeta actual");
  });

  it("genera SARIF, CycloneDX, SPDX y OpenVEX válidos como JSON (Fase 9)", () => {
    const expected: Record<string, (doc: Record<string, unknown>) => unknown> = {
      sarif: (d) => d.version,
      cyclonedx: (d) => d.specVersion,
      spdx: (d) => d.spdxVersion,
      openvex: (d) => d["@context"],
    };
    const values: Record<string, unknown> = {};
    for (const [format, pick] of Object.entries(expected)) {
      const r = cli("--format", format, "--no-color", "tests/sistema");
      expect(r.status, `${format}: ${r.stderr}`).toBe(0);
      values[format] = pick(JSON.parse(r.stdout) as Record<string, unknown>);
    }
    expect(values).toEqual({
      sarif: "2.1.0",
      cyclonedx: "1.6",
      spdx: "SPDX-2.3",
      openvex: "https://openvex.dev/ns/v0.2.0",
    });
  });

  it("--exclude omite carpetas", () => {
    const all = cli(
      "--no-color",
      "--no-health",
      "--no-remediation",
      "--no-priority",
      "--no-depsdev",
      "tests/fixtures",
    );
    const some = cli(
      "--no-color",
      "--no-health",
      "--no-remediation",
      "--no-priority",
      "--no-depsdev",
      "--exclude",
      "proyecto-demo, ./proyecto-python/",
      "tests/fixtures",
    );
    const count = (out: string) => Number(/Manifiestos encontrados: (\d+)/.exec(out)?.[1]);
    expect(count(some.stderr)).toBeLessThan(count(all.stderr));
  });

  it("una carpeta sin manifiestos no falla el pipeline", () => {
    const r = cli("--no-color", "tests/sistema");
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toContain("Manifiestos encontrados: 0");
  });
});
