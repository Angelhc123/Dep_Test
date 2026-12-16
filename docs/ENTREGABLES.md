# Entregables de DepScan frente a los requerimientos del curso

Asignación: *si784-2026-ii-proyecto* (classroom50.org/UPT-FAING-EPIS/si784-2026-ii).
Proyecto: **DepScan — Escáner de dependencias vulnerables (npm y PyPI)**.

| Recurso | Enlace |
|---|---|
| Repositorio de desarrollo | <https://github.com/Angelhc123/Dep_Test> |
| Demo en producción | <https://deptest-production-7f98.up.railway.app> |
| Panel de pruebas y reportes | <https://angelhc123.github.io/Dep_Test/> |
| Repositorio de evidencias (entrega del curso) | <https://github.com/UPT-FAING-EPIS/si784-2026-ii-si784-2026-ii-proyecto-group-13> |

Este documento recorre, uno por uno, los puntos pedidos en la asignación y dice **dónde** está cada evidencia.

---

## Semana 1

### 1. Título

**DepScan: Sistema Web de Detección y Remediación de Dependencias Vulnerables.**

Detecta las dependencias vulnerables de proyectos npm (JavaScript) y PyPI (Python) —incluidas las transitivas—, las prioriza por severidad y le dice al desarrollador exactamente a qué versión cambiar.

### 2. Problema detallado con fuentes

Documentado en `proyecto.md` (planteamiento inicial, con fuentes) y formalizado en `docs/RUP/FD02-EPIS-Informe_Vision.md`, sección 2.2 "Definición del problema":

> El problema de revisar manualmente si las librerías de un proyecto tienen vulnerabilidades conocidas y decidir cómo corregirlas afecta a estudiantes de Ingeniería de Sistemas, desarrolladores de equipos pequeños y docentes que evalúan proyectos. Su impacto es: proyectos entregados con fallas públicas explotables, horas perdidas investigando avisos dispersos, actualizaciones "a ciegas" que rompen la aplicación o siguen siendo vulnerables, y falta de evidencia del estado de seguridad.

**Casos reales que respaldan el problema** (`docs/presentacion/SPEECH.md`, diapositivas 2–3, y FD01 §3):
- **Equifax (2017):** Apache Struts sin parchear durante dos meses → datos de 147 millones de personas expuestos.
- **Log4Shell / Log4j (2021):** CVSS 10.0, explotable con una sola línea de texto; la mayoría de organizaciones no sabía que usaba la librería porque llegaba como dependencia transitiva.
- **OWASP Top 10 (2021), categoría A06:** "Componentes vulnerables y desactualizados", entre los diez riesgos principales de aplicaciones web.
- Dato propio: en OWASP NodeGoat, de 1091 dependencias el **97 %** son transitivas (no aparecen en `package.json`).

Fuentes completas (API de OSV, API de NVD, informe del GAO sobre Equifax, documentación de NodeSecure, OWASP, etc.) listadas al final de `proyecto.md` y en la bibliografía de FD01/FD02.

### 3. Objetivos de investigación y solución medibles

`docs/RUP/FD06-EPIS-PropuestaProyecto.md`, sección 3 (objetivos SMART):

**Objetivo general:** desarrollar e implantar, en el semestre 2026-II, un sistema web que detecte dependencias con vulnerabilidades conocidas en proyectos npm y PyPI y proponga acciones de remediación verificadas.

| Objetivo específico | Medible | Plazo |
|---|---|---|
| OE1 — Resolver la versión exacta de toda dependencia, incluidas las transitivas | Soporte de lockfile npm v1–v3, *workspaces* y `requirements.txt` | Semana 8 |
| OE2 — Detectar vulnerabilidades sin avisos duplicados | Lotes de hasta 1000 paquetes a OSV; 0 duplicados | Semana 9 |
| OE3 — Recomendar una versión de remediación verificada | 100 % de hallazgos con remediación | Semana 12 |
| OE4 — Interfaz web con login e historial | Flujo completo en producción | Semana 13 |
| OE5 — Validar resultados frente a `npm audit` | 0 fallas omitidas, en ≥ 3 repositorios reales | Semana 15 |

**Resultado medido** (`docs/informe/benchmark-2026-10-13.md` y FD05 §4.5): 0 fallas omitidas frente a `npm audit` en NodeGoat, nodejs-goof y vulnerable-node; 100 % de los hallazgos de NodeGoat con remediación verificada contra todos sus avisos.

### 4–7. FD01, FD02, FD03, FD04

| Documento | Contenido | Ubicación |
|---|---|---|
| **FD01** — Informe de Factibilidad | Riesgos, factibilidad técnica/económica/operativa/legal/social/ambiental, análisis financiero (VAN, TIR, B/C) | `docs/RUP/FD01-EPIS-Informe_de_Factibilidad.md` / `.docx` |
| **FD02** — Documento de Visión | Problema, interesados, alcance, capacidades, costos, licenciamiento | `docs/RUP/FD02-EPIS-Informe_Vision.md` / `.docx` |
| **FD03** — Especificación de Requerimientos | 21 RF, 12 RNF, 12 reglas de negocio, 11 casos de uso con diagramas de actividades y secuencia | `docs/RUP/FD03-EPIS-Informe_Especificacion_Requerimientos.md` / `.docx` |
| **FD04** — Arquitectura de Software | Vista de casos de uso, lógica, procesos, despliegue, implementación, datos, patrones y ADR | `docs/RUP/FD04-EPIS-Informe_Arquitectura_de_Software.md` / `.docx` |

Los cuatro están además en formato Word en la raíz del repositorio de evidencias y generados automáticamente desde el `.md` con `docs/RUP/plantilla.js` (formato APA 7).

### 8. Automatización de Análisis Estático (Sonar, Semgrep y Snyk)

Workflow `.github/workflows/calidad.yml`, disparado en cada push a `main`. Herramientas: **SonarCloud**, **Semgrep**, **Snyk** y, de más, **Hadolint** (buenas prácticas del `Dockerfile`).

| Herramienta | Resultado | Evidencia |
|---|---|---|
| Semgrep | ✅ Sin hallazgos abiertos | [GitHub Code Scanning](https://github.com/Angelhc123/Dep_Test/security/code-scanning) |
| Snyk | ✅ Sin hallazgos abiertos | Code Scanning (SCA + Dockerfile) |
| Hadolint | ✅ Sin hallazgos | Code Scanning |
| SonarCloud | Calidad y cobertura | [SonarCloud](https://sonarcloud.io/project/overview?id=Angelhc123_Dep_Test) |

Los hallazgos reportados por Semgrep y SnykCode durante el desarrollo ya se corrigieron (ver historial de commits "fix(seguridad)"). Detalle y guion de demo en `docs/AUTOMATIZACION_PRUEBAS.md` §2.

### 9. Automatización de pruebas unitarias y mutación + reporte

- **Unitarias:** Vitest + cobertura v8 — **149/149**, líneas 92.5 %, ramas 77.0 %. Reporte: `/unitarias` y `/cobertura` del panel.
- **Mutación:** Stryker — **61.1 %** (1577 de 2582 mutantes eliminados). Reporte: `/mutacion` del panel (`reports/mutation/index.html`).
- Código: `packages/*/test`, `apps/api/test`; configuración en `vitest.config.ts` y `stryker.config.mjs`.

### 10. Automatización de pruebas de integración y sistema + reporte

- **Integración:** Vitest + Fastify `inject` + SQLite en memoria — **12/12**. Archivos: `apps/api/test/*.test.ts`. Reporte: `/unitarias` (proyecto *integracion*).
- **Sistema:** Vitest contra el servidor real (proceso aparte, SQLite en disco) — **20/20**. Archivo: `tests/sistema/api-sistema.test.ts`. Reporte: `/sistema`.

### 11. Automatización de pruebas de interfaz de usuario + reporte

Playwright, escritorio y móvil — **14/14**, con video y traza de cada prueba. Archivo: `tests/ui/escaneo.spec.ts`. Reporte: `/ui` del panel (`reports/ui/index.html`).

### 12. Automatización de pruebas de aceptación de usuario + reporte

Gherkin en español + `playwright-bdd`, una historia por caso de uso del FD03 — **11/11** escenarios. Archivos: `tests/aceptacion/features/*.feature` y `tests/aceptacion/steps/pasos.ts`. Reporte: `/aceptacion` del panel (`reports/bdd/index.html`).

### 13. Integrar con 3 aplicaciones externas, o crear un plugin de VS Code con *skills* y agente

Se eligió la **segunda opción**: la extensión **DepScan para VS Code** (`apps/vscode/`).

| Pieza pedida | Qué se construyó |
|---|---|
| Plugin de VS Code | Subraya la librería vulnerable, hover con el detalle, Quick Fix a la versión segura verificada, panel lateral y barra de estado |
| Skills | 3 *Language Model Tools*: `depscan_scan`, `depscan_vulnerability`, `depscan_fix`, más la skill de Claude Code `revisar-dependencias` |
| Agente | `@depscan` en el chat de VS Code (`/scan`, `/fix`, `/explain` y preguntas libres), con un bucle de *tool calling* |

Reutiliza el mismo motor (`@depscan/core`) que la web, la API y la CLI: ningún análisis se duplicó. Pruebas: **17/17** unitarias (`manifiestos.ts`) y **8/8** E2E en un VS Code real (`@vscode/test-electron`, `xvfb-run` en CI). El `.vsix` se genera y publica solo en cada push, en el panel. Detalle completo y guion de demo (≈4 min) en `docs/RETO_VSCODE.md`.

Dentro de la propia aplicación web hay un botón **"⬇ Instalar en VS Code"** (arriba a la derecha) que descarga el `.vsix` y muestra capturas de cómo instalarla y usarla.

---

## Semanas 2, 3 y 4

### 14. Video de explicación/venta de la aplicación (≤ 10 minutos)

Enlace: ver `VideoProyecto/VideoProyecto.txt` en el repositorio de evidencias. Guion disponible en `docs/presentacion/SPEECH.md` (estructura resumida, no la versión completa de 28 diapositivas) y en las diapositivas `docs/presentacion/DepScan-Presentacion.(html|pdf)`.

### 15. 50 videos de estudiantes o usuarios utilizando la aplicación

Enlace a la carpeta con los videos: ver `VideoUsuarios.txt` en el repositorio de evidencias.

---

## Resumen de automatización (todo corre solo en cada push)

```mermaid
flowchart LR
    PUSH[push a main] --> CAL[calidad.yml]
    PUSH --> PRU[pruebas.yml]
    CAL --> SON[SonarCloud] & SEM[Semgrep] & SNY[Snyk] & HAD[Hadolint]
    SEM & SNY & HAD --> CS[GitHub Code scanning]
    PRU --> U[Unitarias 149/149] & M[Mutación 61.1%]
    PRU --> I[Integración 12/12] & S[Sistema 20/20]
    PRU --> UI[Interfaz 14/14] & A[Aceptación 11/11]
    PRU --> VSC[Extensión VS Code 17/17 + 8/8 E2E]
    U & M & I & S & UI & A & VSC --> PUB[Publicar]
    PUB --> GP[GitHub Pages: panel + reportes HTML]
```

Detalle ampliado de cada fila en `docs/AUTOMATIZACION_PRUEBAS.md` y `docs/NO_FUNCIONALES.md`.
