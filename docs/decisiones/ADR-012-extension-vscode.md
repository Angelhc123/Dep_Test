# ADR-012: Extensión de VS Code como adaptador adicional del núcleo

- Estado: aceptada
- Fecha: 2026-11-20

## Contexto

El reto de la unidad pedía integrar la aplicación con otras tres aplicaciones, o crear un plugin de VS Code junto con
*skills* y un agente. Se eligió la segunda opción: llevar DepScan al editor donde el desarrollador escribe el código,
sin duplicar la lógica de análisis que ya existe en `packages/core`.

## Decisión

- La extensión (`apps/vscode/`) es un **adaptador de entrada más** de la arquitectura hexagonal (ADR-06): reutiliza
  `@depscan/core` igual que la web, la API y la CLI.
- `controlador.ts` escanea el workspace y publica diagnósticos, barra de estado y panel lateral; `proveedores.ts`
  ofrece el hover y el Quick Fix a la versión segura verificada; `motor.ts` mantiene una caché persistente en
  `globalStorage`.
- Tres *skills* (*Language Model Tools*) exponen el motor a la IA del editor: `depscan_scan`, `depscan_vulnerability`
  y `depscan_fix`. El agente `@depscan` (`agente.ts`) usa un bucle de *tool calling*: el modelo decide qué skill
  invocar, la extensión la ejecuta sobre el proyecto real y le devuelve el resultado, sin inventar CVE ni versiones
  (RNF-12).
- El `.vsix` se genera y publica solo en cada push, en GitHub Pages.

## Alternativas descartadas

- Duplicar el motor dentro de la extensión: se descartó porque rompería la coherencia de resultados entre el editor,
  la web, la API y la CLI.
- Integrar con tres aplicaciones externas (la otra opción del reto): se descartó porque el plugin de VS Code aporta
  más valor directo al flujo del desarrollador y reutiliza toda la base de pruebas ya construida.

## Consecuencias

- Las 17 pruebas unitarias de `manifiestos.ts` y las 8 pruebas E2E (`@vscode/test-electron`, VS Code real en
  `xvfb-run`) se suman a las 251 pruebas automatizadas del resto del sistema.
- El agente depende de un modelo de chat activo (por ejemplo, GitHub Copilot) solo para preguntas libres; `/scan` y
  `/fix` funcionan sin modelo.
- Cualquier cambio en `packages/core` se refleja automáticamente en la extensión, sin mantenimiento adicional.
