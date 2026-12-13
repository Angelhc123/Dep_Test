import { Card } from "../components/ui";

const PASOS = [
  "Descarga depscan.vsix con el botón de arriba.",
  "Abre VS Code (1.99 o superior).",
  "Ve a Extensiones (el ícono de los cuadrados en la barra lateral) → el menú “⋯” de arriba → Instalar desde VSIX…",
  "Elige el archivo depscan.vsix que descargaste y espera a que termine de instalarse.",
  "Abre un proyecto JavaScript, Python, Java/Kotlin/Android, .NET, Flutter/Dart, Go, Rust, PHP, Ruby, Elixir, R o Julia: las librerías vulnerables aparecen subrayadas.",
];

const CAPTURAS: [string, string, string][] = [
  [
    "subrayado",
    "Subrayado",
    "La librería vulnerable se marca directo en package.json, el lockfile o requirements.txt.",
  ],
  [
    "hover",
    "Hover con el detalle",
    "Severidad, CVSS, enlace a OSV y la versión segura verificada, al pasar el mouse.",
  ],
  ["quickfix", "Quick Fix", "“Actualizar a la versión segura verificada” con un clic, conservando ^ / ~."],
  ["panel", "Panel y barra de estado", "Árbol de hallazgos por severidad y el contador de vulnerables."],
];

/** Página de descarga e instalación de la extensión de VS Code (reto de integración). */
export function Extension() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">DepScan para VS Code</h1>
        <p className="mt-1 text-zinc-600 dark:text-zinc-400">
          La misma revisión de la web, dentro del editor: subrayado, Quick Fix a la versión segura verificada
          y un agente de IA (<code>@depscan</code>) con sus propias <em>skills</em>.
        </p>
      </div>

      <a
        href="/depscan.vsix"
        download
        className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-4 py-2.5 font-semibold text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
      >
        ⬇ Descargar depscan.vsix
      </a>

      <Card>
        <h2 className="mb-3 font-semibold">Cómo instalarla</h2>
        <ol className="space-y-2">
          {PASOS.map((texto, i) => (
            <li key={texto} className="flex gap-3 text-sm">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-xs font-bold text-white dark:bg-zinc-100 dark:text-zinc-900">
                {i + 1}
              </span>
              <span className="text-zinc-600 dark:text-zinc-300">{texto}</span>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-xs text-zinc-500">
          También por terminal: <code>code --install-extension depscan.vsix</code>. Las preguntas libres del
          agente <code>@depscan</code> necesitan un modelo de chat activo (por ejemplo, GitHub Copilot);{" "}
          <code>/scan</code> y <code>/fix</code> funcionan sin modelo.
        </p>
      </Card>

      <div>
        <h2 className="mb-3 font-semibold">Así se ve una vez instalada</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {CAPTURAS.map(([slug, titulo, texto]) => (
            <Card key={slug}>
              <img
                src={`/extension/vscode-${slug}.png`}
                alt={titulo}
                className="mb-2 hidden rounded-lg border border-zinc-200 dark:block dark:border-zinc-800"
              />
              <img
                src={`/extension/vscode-${slug}-c.png`}
                alt={titulo}
                className="mb-2 block rounded-lg border border-zinc-200 dark:hidden dark:border-zinc-800"
              />
              <h3 className="font-semibold">{titulo}</h3>
              <p className="text-sm text-zinc-600 dark:text-zinc-400">{texto}</p>
            </Card>
          ))}
        </div>
      </div>

      <p className="text-xs text-zinc-500">
        Código fuente, skills y pruebas E2E en <code>apps/vscode</code> del repositorio.
      </p>
    </div>
  );
}
