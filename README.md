# depscan — escáner de dependencias vulnerables

Lee los manifiestos y lockfiles de un proyecto — JavaScript: `package.json` con `package-lock.json`, `yarn.lock`
(v1 y Berry), `pnpm-lock.yaml` o `bun.lock`; Python: `requirements*.txt`, `pyproject.toml` (PEP 621, Poetry, PDM, uv),
`Pipfile`, `poetry.lock`, `uv.lock`, `pdm.lock` o `Pipfile.lock`; además Flutter/Dart (`pubspec.lock`), Go
(`go.mod`), Rust (`Cargo.lock`), PHP (`composer.lock`), Ruby (`Gemfile.lock`), Elixir/Erlang (`mix.lock`), R
(`renv.lock`), Julia (`Manifest.toml`), Java/Kotlin/Android/Scala/Clojure (`pom.xml`, `build.gradle(.kts)`,
`libs.versions.toml`, `gradle.lockfile`, `build.sbt`, `deps.edn`, `project.clj`; sin lockfile, las transitivas
vienen de **deps.dev**), .NET (`*.csproj`, `Directory.Packages.props`, `packages.lock.json`, `packages.config`),
iOS/macOS (`Package.resolved`, `Podfile.lock`), Haskell (`cabal.project.freeze`, `stack.yaml.lock`), C/C++ con Conan
(`conan.lock`), los workflows de **GitHub Actions** y cualquier **SBOM CycloneDX o SPDX** —,
obtiene la **versión
exacta** de cada dependencia directa y transitiva, la cruza con **OSV** (y opcionalmente **NVD**) y aplica lógica propia:
deduplicación CVE/GHSA/PYSEC, prioridad por severidad, versión mínima segura con aviso de salto mayor y semáforo de riesgo.

- **Web** (React) para subir archivos o escanear un repo de GitHub, con historial y comparación.
- **Login con Google y GitHub**: importa tus repos (también los privados) y escanéalos con un clic.
- **Soluciones por hallazgo**: versión recomendada, todas las versiones seguras de la librería, comandos
  (`npm install`, `npm update`, `overrides`, `pip install`) y, si sigues con la versión vulnerable, mitigaciones y parches.
- **Alertas de salud** aparte de las vulnerabilidades: malware, paquetes deprecados o retirados, frameworks, runtimes e
  imágenes Docker sin soporte (endoflife.date), repositorios abandonados (OpenSSF Scorecard), licencias copyleft y
  acciones de GitHub sin fijar por SHA.
- **Reporte descargable en HTML y PDF**, y exportación a **SARIF** (GitHub Code Scanning), **CycloneDX 1.6** y
  **SPDX 2.3** (SBOM) y **OpenVEX**.
- **API** REST (Fastify + SQLite).
- **CLI** para CI: código de salida ≠ 0 si hay hallazgos sobre el umbral.
- Despliegue en **Railway** con un solo servicio.

> Planteamiento: [`docs/planificacion/PLANTEAMIENTO.md`](docs/planificacion/PLANTEAMIENTO.md) · Arquitectura: [`docs/RUP/FD04-EPIS-Informe_Arquitectura_de_Software.md`](docs/RUP/FD04-EPIS-Informe_Arquitectura_de_Software.md) ·
> Despliegue: [`docs/DESPLIEGUE.md`](docs/DESPLIEGUE.md) · Benchmark: [`docs/informe/`](docs/informe/)

## Requisitos

- Node.js **24** y Visual Studio Code (al abrir la carpeta sugiere las extensiones). No hace falta otro IDE.

## Uso local

```bash
npm install
npm run dev        # API en :3000 + web en :5173 (con recarga)
```

Abre http://localhost:5173. Para producción local: `npm run build && npm start` (todo en http://localhost:3000).

### CLI

```bash
npm run build
npm run scan -- ./mi-proyecto                       # tabla en la terminal
npm run scan -- ./mi-proyecto -f html -o reporte.html
npm run scan -- --github OWASP/NodeGoat --fail-on high
npm run scan -- --help
```

| Opción                                        | Efecto                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| `--fail-on critical\|high\|medium\|low\|none` | Umbral para salir con código 1 (por defecto `critical`).                             |
| `--estimate`                                  | Sin lockfile, estima la versión con el registro npm/PyPI (se marca como estimación). |
| `--nvd`                                       | Usa el CVSS oficial de NVD (`NVD_API_KEY` opcional).                                 |
| `--exploits`                                  | Busca exploits públicos (Metasploit, Exploit-DB; descarga ~22 MB al día).            |
| `--no-priority`                               | No consulta CISA KEV, EPSS ni Vulnrichment (priorización P0–P6, ADR-013).            |
| `--no-dev`                                    | Ignora dependencias de desarrollo.                                                   |
| `--no-remediation`                            | No calcula versiones seguras ni mitigaciones (más rápido).                           |
| `--no-health`                                 | No revisa deprecados, fin de soporte, licencias ni Scorecard.                        |
| `-f sarif\|cyclonedx\|spdx\|openvex`          | Salida para Code Scanning, SBOM o plantilla VEX (además de `table`, `json`, `html`). |

### En GitHub Actions

El repositorio es también una acción (`action.yml`): escanea, sube el SARIF a Code Scanning y falla el job según
el umbral.

```yaml
permissions:
  contents: read
  security-events: write
steps:
  - uses: actions/checkout@v4
  - uses: Angelhc123/Dep_Test@main # mejor: fíjala por SHA
    with:
      fail-on: high # critical | high | medium | low | none
      sbom: cyclonedx # opcional: también genera depscan.cdx.json
```

### "No me afecta": archivos VEX

Si una falla no aplica a tu proyecto (por ejemplo, la función vulnerable nunca se llama), exporta la plantilla
OpenVEX (`-f openvex` o desde la web), cambia su `status` a `not_affected` con una `justification` y guárdala en la
raíz como `.depscan-vex.json`. DepScan la respeta en los escaneos siguientes: la falla sale de los hallazgos y queda
listada como "suprimida por VEX", con su justificación. También acepta `*.openvex.json` y el análisis VEX de CycloneDX.

## Pruebas y calidad

```bash
npm test             # Vitest: core y API, sin internet
npm run test:coverage  # + reporte de cobertura (gate interno ≥80%)
npm run typecheck
npm run lint
npm run benchmark    # depscan vs npm audit vs osv-scanner en repos fijados por commit
```

CI aplica además SonarCloud, Snyk, Semgrep y análisis estático del `Dockerfile`, y publica un panel
de cobertura/calidad en GitHub Pages. Ver [docs/curso/CALIDAD.md](docs/curso/CALIDAD.md).

## Estructura

```
packages/core   motor del escáner (sin dependencias de runtime)
apps/api        Fastify + SQLite; sirve también la web
apps/cli        línea de comandos
apps/web        React + Vite + Tailwind
benchmark       comparación reproducible con otras herramientas
docs            arquitectura, despliegue, decisiones e informe
```

## Limitaciones

- Indica que una versión tiene una falla **conocida**, no si el código usa la función afectada.
- Solo detecta lo ya publicado en OSV/NVD.
- Sin lockfile la precisión baja.
- Requiere internet y depende de la disponibilidad de OSV/NVD.
