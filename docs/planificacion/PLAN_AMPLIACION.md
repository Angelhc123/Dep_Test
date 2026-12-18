# Plan de ampliación de DepScan: cobertura máxima

> **Objetivo:** que DepScan cubra **todos los ecosistemas y todas las fuentes públicas de datos** que existen para detectar dependencias vulnerables, sin que una fuente contradiga, duplique o rompa a otra.
>
> **Alcance:** todos los lenguajes con datos públicos de vulnerabilidades (web, backend, móvil y ciencia de datos), además del CI (GitHub Actions), las imágenes Docker, la priorización por explotación real y la salud de las dependencias.
>
> Estado: **propuesta** · Fecha: 2026-12-13 · Base: commit `2d44cd2`.

---

## Índice

1. [Estado actual (verificado en el código)](#1-estado-actual-verificado-en-el-código)
2. [Reglas para que las fuentes no choquen](#2-reglas-para-que-las-fuentes-no-choquen)
3. [Arquitectura objetivo](#3-arquitectura-objetivo)
4. [Catálogo de fuentes de datos](#4-catálogo-de-fuentes-de-datos)
5. [Precedencia: qué dato gana](#5-precedencia-qué-dato-gana)
6. [Catálogo de ecosistemas](#6-catálogo-de-ecosistemas)
7. [Móvil y frameworks](#7-móvil-y-frameworks)
8. [Alertas de salud (sección aparte)](#8-alertas-de-salud-sección-aparte)
9. [Nuevo modelo de riesgo (semáforo)](#9-nuevo-modelo-de-riesgo-semáforo)
10. [Cambios en el modelo de datos](#10-cambios-en-el-modelo-de-datos)
11. [Cambios por aplicación (API, CLI, web, VS Code)](#11-cambios-por-aplicación-api-cli-web-vs-code)
12. [Salidas e integración](#12-salidas-e-integración)
13. [Telemetría extendida y privacidad](#13-telemetría-extendida-y-privacidad)
14. [Fases, entregables y criterios de aceptación](#14-fases-entregables-y-criterios-de-aceptación)
15. [Estrategia de pruebas](#15-estrategia-de-pruebas)
16. [Riesgos y mitigaciones](#16-riesgos-y-mitigaciones)
17. [Limitaciones que se declaran](#17-limitaciones-que-se-declaran)
18. [ADRs a redactar](#18-adrs-a-redactar)
19. [Pendientes de verificar antes de implementar](#19-pendientes-de-verificar-antes-de-implementar)

---

## 1. Estado actual (verificado en el código)

| Aspecto | Hoy | Dónde |
|---|---|---|
| Ecosistemas | `npm` y `PyPI` | `packages/core/src/domain/types.ts` L2 |
| Manifiestos | `package.json`, `package-lock.json` (v1–v3), `npm-shrinkwrap.json`, `requirements*.txt` (con `-r`, `-c`, extras, marcadores, URL, `-e`) | `packages/core/src/project/files.ts`, `parsers/` |
| Comparadores de versión | Propios: `semver.ts`, `pep440.ts` (ADR-003) | `packages/core/src/versions/` |
| Selección del comparador | `ecosystem === "npm" ? semver : pep440` → **un tercer ecosistema se compararía como Python sin dar error** | `packages/core/src/versions/index.ts` |
| Fuente principal | OSV (`querybatch` + detalle por ID) | `sources/osv/osv-client.ts` |
| Enriquecimiento | NVD por CVE; **su CVSS reemplaza al de OSV** | `sources/nvd/nvd-client.ts`, `analysis/analyze.ts` `applyNvd` L136 |
| Deduplicación | Por alias (CVE/GHSA/PYSEC…) | `analysis/analyze.ts` `dedupe` L86 |
| Avisos retirados (`withdrawn`) | ✅ Ya se descartan | `scan.ts` L85, `remediation.ts` L105 |
| Guía por tipo de falla (CWE) | ✅ Ya existe | `analysis/cwe-guidance.ts`, `Mitigation.source: "cwe"` |
| Paquetes maliciosos (`MAL-`) | ❌ Se tratan como una vulnerabilidad más | — |
| Versiones retiradas (yanked) y deprecadas | Se excluyen al **recomendar** versiones, pero **no se avisa** si la versión instalada lo está | `sources/registry/registry-client.ts` L6–45 |
| Riesgo | Solo según la severidad: crítica/alta → rojo, media/desconocida → ámbar, baja → verde | `analysis/analyze.ts` `riskOf` L148 |
| Remediación | Comandos fijos de `npm install` / `pip install` | `analysis/remediation.ts` L169–201 |
| Lugares con `"npm"` / `"PyPI"` escritos en el código | 10 archivos (core, web y extensión) | ver `grep '"npm"\|"PyPI"'` |

---

## 2. Reglas para que las fuentes no choquen

Estas reglas son **obligatorias** para cualquier fuente nueva y se comprueban con pruebas (sección 14).

1. **Un papel por fuente.** Cada fuente tiene exactamente uno de estos papeles:
   - **Descubrir:** crea hallazgos de vulnerabilidad.
   - **Resolver:** dice qué versión exacta se instala y qué transitivas hay.
   - **Enriquecer:** añade datos a un hallazgo que ya existe. **Nunca lo crea ni lo borra.**
   - **Salud:** genera *alertas* en una sección aparte. Nunca crea vulnerabilidades.
2. **Una sola fuente descubre en cada ecosistema.** OSV en todos los que cubre. OSS Index **solo** en los que OSV no cubre (CocoaPods). Así no hay dos fuentes que descubran lo mismo.
3. **Se deduplica por alias.** Todo hallazgo pasa por `dedupe()`. Las fuentes que enriquecen se cruzan por **ID de CVE** (o por alias), así que no pueden duplicar.
4. **La precedencia es fija** (sección 5). Cuando dos fuentes dan valores distintos para el mismo dato, gana siempre la misma y se guarda **de dónde salió** (`provenance`). No se mezclan ni se promedian valores.
5. **Las alertas de salud no se mezclan con las vulnerabilidades.** Van en `report.alerts`, no suman a `bySeverity` y tienen su propio contador.
6. **Ninguna fuente puede romper el escaneo.** Cada proveedor tiene un tiempo máximo de espera, reintentos limitados, un circuit breaker y caché. Si falla, el reporte incluye `sourcesStatus: { kev: "unavailable" }` y el escaneo termina igual.
7. **Todas las fuentes se pueden desactivar.** Desde la configuración, la CLI (`--sources osv,nvd,kev`) y la API.
8. **Los resultados son deterministas.** Con la misma caché y las mismas entradas, el reporte es el mismo, con el orden estable de `sortFindings`.

---

## 3. Arquitectura objetivo

```mermaid
flowchart LR
  subgraph Entrada
    F[ProjectFiles]
  end
  subgraph Plugins["Plugins de ecosistema (uno por ecosistema)"]
    D[detect] --> P[parse] --> V[versionScheme]
    V --> RG[registry]
    RG --> RM[remediation]
  end
  subgraph Proveedores["Proveedores de datos (por papel)"]
    RES["Resolver<br/>lockfile · deps.dev · registro"]
    DIS["Descubrir<br/>OSV · OSS Index (solo huecos)"]
    ENR["Enriquecer<br/>NVD · Vulnrichment · KEV · EPSS · exploits"]
    HEA["Salud<br/>deprecated/yanked · endoflife · Scorecard · licencias"]
  end
  F --> D
  P --> RES --> DIS --> DEDUPE[dedupe por alias] --> ENR --> RISK[modelo de riesgo]
  RES --> HEA
  RISK --> REP[ScanReport<br/>findings + alerts + provenance + sourcesStatus]
  HEA --> REP
  REP --> OUT["Salidas<br/>JSON · HTML · PDF · SARIF · CycloneDX · SPDX · VEX"]
```

### 3.1 Contrato de un plugin de ecosistema

```ts
// packages/core/src/ecosystems/types.ts
export interface VersionScheme {
  parse(v: string): unknown | null;
  compare(a: string, b: string): number;
  satisfies(version: string, range: string): boolean;
  maxSatisfying(versions: string[], range: string): string | null;
  exact(range: string): string | null;
  major(v: string): number | null;
}

export interface EcosystemPlugin {
  id: Ecosystem;                 // "npm" | "PyPI" | "Pub" | "Maven" | …
  osvName: string;               // nombre exacto en OSV
  purlType: string;              // "npm", "pypi", "pub", "maven"… (para SBOM)
  manifests: { match(path: string): boolean; kind: "lockfile" | "manifest" }[];
  parse(files: ProjectFiles, path: string): ParseResult;     // Dependency[] + warnings
  versions: VersionScheme;
  registry?: RegistryAdapter;    // listVersions, deprecated/yanked, latest
  remediation: {
    upgradeCommand(dep: Dependency, version: string): string;
    overrideSnippet?(dep: Dependency, version: string): Remediation["snippet"];
  };
}
```

- Un registro central (`ecosystems/index.ts`) sustituye todos los `if (ecosystem === "npm")`.
- **Detalle importante:** OSV hace la **detección** en su servidor (con `querybatch` y una versión exacta, OSV ya decide si esa versión está afectada). El comparador propio solo hace falta para la **remediación** (versión segura mínima, opciones de actualización). Por eso, un comparador imperfecto en un ecosistema nuevo **no genera falsos negativos en la detección**. Solo afecta a la recomendación.

### 3.2 Contrato de un proveedor de datos

```ts
export type ProviderRole = "discover" | "resolve" | "enrich" | "health";

export interface DataProvider {
  id: string;                    // "osv" | "nvd" | "kev" | "epss" | …
  role: ProviderRole;
  ecosystems?: Ecosystem[];      // solo para "discover"/"resolve": dónde actúa
  enabled(opts: ScanOptions): boolean;
  timeoutMs: number;
  cacheTtlSeconds: number;
}
```

### 3.3 Estructura de carpetas propuesta

```
packages/core/src/
  ecosystems/            ← NUEVO: un directorio por ecosistema
    npm/      { plugin.ts, package-json.ts, lockfile.ts, yarn-lock.ts, pnpm-lock.ts }
    pypi/     { plugin.ts, requirements.ts, poetry-lock.ts, pipfile-lock.ts, uv-lock.ts, pyproject.ts }
    pub/      { plugin.ts, pubspec-lock.ts }
    maven/    { plugin.ts, pom.ts, gradle.ts, version-catalog.ts, gradle-lockfile.ts, maven-version.ts }
    go/  cargo/  nuget/  rubygems/  packagist/  hex/  cran/  hackage/  julia/  swift/  cocoapods/  conan/
    github-actions/  docker/
    index.ts             ← registro de plugins
  providers/             ← NUEVO: fuentes por papel
    discover/ { osv.ts, oss-index.ts }
    resolve/  { deps-dev.ts }
    enrich/   { nvd.ts, vulnrichment.ts, kev.ts, epss.ts, exploits.ts }
    health/   { registry-health.ts, endoflife.ts, scorecard.ts, licenses.ts }
  analysis/  report/  scan.ts   (se mantienen)
  versions/  → se mueven a ecosystems/*/ (semver se comparte entre npm, Pub, Cargo…)
```

---

## 4. Catálogo de fuentes de datos

| # | Fuente | Papel | Qué aporta | Acceso | Costo | Caché sugerida |
|---|---|---|---|---|---|---|
| 1 | **OSV** (`api.osv.dev`) | Descubrir | Vulnerabilidades de todos los ecosistemas; reúne GHSA, PyPA, RustSec, Go, Android, distribuciones Linux y paquetes maliciosos (`MAL-`) | `POST /v1/querybatch`, `GET /v1/vulns/{id}`, `POST /v1/query` | Gratis | detalle 24 h (ya existe) |
| 2 | **Sonatype OSS Index** | Descubrir (**solo CocoaPods** y huecos de OSV) | Vulnerabilidades por *purl* | API REST con usuario y token | Gratis con registro | 24 h |
| 3 | **deps.dev** (Google) | Resolver + Salud | Grafo de dependencias resuelto (npm, PyPI, Maven, Go, Cargo, NuGet), licencias, OpenSSF Scorecard | `api.deps.dev/v3/...` | Gratis | 24 h |
| 4 | **NVD** | Enriquecer | CVSS oficial, descripción, CWE | Ya implementado | Gratis (5 req/30 s; 50 con key) | 24 h (ya existe) |
| 5 | **CISA Vulnrichment** | Enriquecer (respaldo de NVD) | CVSS y CWE de CVEs que NVD todavía no analizó (NVD acumula retraso desde 2024) | Registro CVE (contenedor ADP de CISA) / repo `cisagov/vulnrichment` | Gratis | 24 h |
| 6 | **CISA KEV** | Enriquecer | "Explotada activamente", fecha de alta, plazo, uso en ransomware | Un JSON descargable completo | Gratis | 24 h (descarga diaria) |
| 7 | **FIRST EPSS** | Enriquecer | Probabilidad de explotación en 30 días y percentil | `api.first.org/data/v1/epss?cve=...` (en lote) | Gratis | 24 h |
| 8 | **Exploit-DB** | Enriquecer | Existe un exploit público (cruce por CVE) | CSV del repositorio oficial | Gratis | 24 h |
| 9 | **Metasploit** (metadatos de módulos) | Enriquecer | Existe un módulo de ataque listo para usar | JSON de metadatos del repo `rapid7/metasploit-framework` | Gratis | 24 h |
| 10 | **Registros de paquetes** (npm, PyPI, pub.dev, Maven Central, crates.io, proxy.golang.org, NuGet, RubyGems, Packagist, hex.pm, CRAN, Hackage…) | Resolver + Salud | Versiones publicadas, versión estimada sin lockfile, deprecated/yanked | API de cada registro | Gratis | 1 h (ya existe) |
| 11 | **endoflife.date** | Salud | Fin de soporte de runtimes y frameworks | `endoflife.date/api/...` | Gratis | 24 h |
| 12 | **OpenSSF Scorecard** | Salud | Nota de salud del repositorio (0–10) | Vía deps.dev o `api.securityscorecards.dev` | Gratis | 7 días |
| 13 | **Licencias** (deps.dev; ClearlyDefined como respaldo) | Salud | Licencia SPDX de cada dependencia | deps.dev / `api.clearlydefined.io` | Gratis | 7 días |
| — | GHSA directo | **No se usa** | Ya viene dentro de OSV (sería duplicar) | — | — | — |
| — | Snyk, Mend, JFrog, VulnCheck completo | **No se usa** | De pago; Snyk solo como comparación en el benchmark | — | — | — |

---

## 5. Precedencia: qué dato gana

| Dato | 1.º | 2.º | 3.º | 4.º | Nunca de |
|---|---|---|---|---|---|
| Existencia de la vulnerabilidad | OSV | OSS Index (solo ecosistemas sin OSV) | — | — | NVD, KEV, EPSS, exploits |
| Aviso retirado | OSV `withdrawn` → **se descarta** | — | — | — | — |
| Rangos afectados / versión que lo corrige | OSV | OSS Index (solo CocoaPods) | — | — | NVD (sus CPE no sirven para paquetes) |
| CVSS (puntaje y vector) | NVD *(como hoy, `applyNvd`)* | CISA Vulnrichment | Vector CVSS de OSV/GHSA | Etiqueta de OSV (`osv-label`) | EPSS |
| CWE | Aviso OSV/GHSA | NVD | Vulnrichment | — | — |
| ¿Explotada activamente? | KEV | — | — | — | EPSS (es una probabilidad, no un hecho) |
| ¿Exploit público? | Metasploit | Exploit-DB | — | — | — |
| Probabilidad de explotación | EPSS | — | — | — | — |
| ¿Malware? | OSV con ID `MAL-` | — | — | — | — |
| Versión exacta instalada | Lockfile | Versión fijada en el manifiesto (`==`, versión exacta) | deps.dev (grafo resuelto) | Estimación con el registro | — |
| Transitivas | Lockfile | deps.dev | — | — | — |
| Deprecated / yanked | Registro del ecosistema | — | — | — | — |
| Fin de soporte | endoflife.date | — | — | — | — |
| Licencia | deps.dev | ClearlyDefined | Campo `license` del manifiesto | — | — |

Cada valor guarda su origen en `provenance` (por ejemplo, `{ cvss: "nvd", cwe: "osv", kev: "cisa-kev" }`) y la web lo muestra en la trazabilidad.

---

## 6. Catálogo de ecosistemas

Leyenda de dificultad: 🟢 fácil · 🟡 media · 🔴 difícil. "Transitivas" indica si el archivo trae el árbol completo.

### 6.1 Web, backend y escritorio

| Ecosistema (OSV) | Lenguajes / frameworks | Archivos | Transitivas | Comparador | Registro | Comando de remediación | Dificultad |
|---|---|---|---|---|---|---|---|
| `npm` ✅ | JS/TS: React, Angular, Vue, Next, Nest, Express, React Native, Ionic, Electron | `package.json`, `package-lock.json`, `npm-shrinkwrap.json` ✅ · **`yarn.lock` (v1 y Berry)**, **`pnpm-lock.yaml`**, `bun.lock` | Sí (lockfiles) | semver ✅ | registry.npmjs.org ✅ | `npm i`, `yarn up`, `pnpm up` | 🟡 |
| `PyPI` ✅ | Python: Django, Flask, FastAPI, pandas, TensorFlow | `requirements*.txt` ✅ · **`poetry.lock`**, **`Pipfile.lock`**, **`uv.lock`**, `pyproject.toml`, `setup.cfg`, `pdm.lock` | Sí (lockfiles) | PEP 440 ✅ | pypi.org ✅ | `pip install`, `poetry add`, `uv add`, `pipenv install` | 🟢–🟡 |
| `Maven` | Java, Kotlin, Scala, Groovy, Clojure: Spring, Quarkus, Micronaut, Ktor, Play | `pom.xml`, `build.gradle(.kts)`, `gradle/libs.versions.toml`, `gradle.lockfile`, `build.sbt`, `deps.edn`, `project.clj` | Solo `gradle.lockfile`; resto vía **deps.dev** | **Maven ComparableVersion** (nuevo) | Maven Central | editar versión / `dependencyManagement` / catálogo | 🔴 |
| `Go` | Go: Gin, Echo, Fiber | `go.mod`, `go.sum` | Sí (`go.mod` con MVS) | semver + pseudo-versiones + `+incompatible` | proxy.golang.org | `go get mod@v` | 🟢 |
| `crates.io` | Rust: Tokio, Actix, Axum, Tauri | `Cargo.lock`, `Cargo.toml` | Sí | semver (reglas de Cargo) | crates.io | `cargo update -p x --precise v` | 🟢 |
| `NuGet` | C#, F#, VB: ASP.NET, Blazor, **.NET MAUI**, Unity (parcial) | `packages.lock.json`, `*.csproj`, `Directory.Packages.props`, `packages.config` | Solo `packages.lock.json`; resto vía deps.dev | versión NuGet (nuevo) | api.nuget.org | `dotnet add package x -v v` | 🟡 |
| `RubyGems` | Ruby: Rails, Sinatra | `Gemfile.lock`, `Gemfile` | Sí | `Gem::Version` (nuevo) | rubygems.org | `bundle update x` | 🟢 |
| `Packagist` | PHP: Laravel, Symfony, WordPress (plugins vía Composer) | `composer.lock`, `composer.json` | Sí | versión Composer (nuevo) | repo.packagist.org | `composer require x:v` | 🟢 |
| `Hex` | Elixir, Erlang: Phoenix | `mix.lock`, `rebar.lock` | Sí | semver | hex.pm | `mix deps.update x` | 🟢 |
| `CRAN` / `Bioconductor` | R | `renv.lock` | Sí | versión R (nuevo) | CRAN | `renv::install("x@v")` | 🟢 |
| `Hackage` | Haskell | `cabal.freeze`, `stack.yaml.lock` | Sí | PVP (nuevo) | hackage.haskell.org | editar restricción | 🟡 |
| `Julia` | Julia | `Manifest.toml` | Sí | semver | registro General | `Pkg.add(name=, version=)` | 🟢 |
| `ConanCenter` | C/C++ | `conanfile.txt`, `conanfile.py`, `conan.lock` | `conan.lock` | versión Conan (nuevo) | ConanCenter | editar referencia | 🟡 (cobertura parcial) |

### 6.2 Infraestructura y cadena de suministro

| Ecosistema (OSV) | Qué | Archivos | Comparador | Dificultad |
|---|---|---|---|---|
| `GitHub Actions` | Acciones usadas en el CI | `.github/workflows/*.yml`, `action.yml` | semver de tags; aviso si se usa una rama o un tag sin fijar por SHA | 🟢 |
| `Debian`, `Ubuntu`, `Alpine` (+ endoflife.date) | Imagen base de Docker | `Dockerfile` (`FROM`), `docker-compose.yml` | dpkg / apk (nuevo) | 🟡: sin construir la imagen solo se conoce la **imagen y su versión** (fin de soporte), no los paquetes del sistema; los paquetes requieren analizar la imagen (fuera de alcance del servidor web) |

---

## 7. Móvil y frameworks

### 7.1 Plataformas móviles

| Plataforma | Ecosistema que la cubre | Archivos | Calidad de los datos | Notas |
|---|---|---|---|---|
| **Flutter / Dart** | `Pub` (OSV) | **`pubspec.lock`**, `pubspec.yaml` | ⚠️ Pocos avisos publicados | Lockfile con transitivas: fácil. Comparador ≈ semver. Remediación: `flutter pub upgrade x` / `dart pub add x:v`. El SDK de Flutter se revisa con endoflife.date. |
| **Android nativo (Kotlin/Java)** | `Maven` (OSV) + deps.dev | `build.gradle(.kts)`, `libs.versions.toml`, `gradle.lockfile` | ✅ Muchos avisos (OkHttp, Retrofit, Jackson, Firebase…) | Gradle es un programa: sin lockfile se marca como `registry-estimate` y deps.dev completa las transitivas. |
| **Kotlin Multiplatform** | `Maven` | igual que Android | ✅ | Mismo plugin |
| **iOS (Swift Package Manager)** | `SwiftURL` (OSV) | `Package.resolved` | ⚠️ Pocos | Las dependencias se identifican por URL del repo |
| **iOS (CocoaPods)** | **OSS Index** (no está en OSV) | `Podfile.lock` | ⚠️ Pocos | Única fuente que sale de OSV |
| **iOS (Carthage)** | — | `Cartfile.resolved` | ❌ Sin base pública | Solo inventario y fin de soporte; se declara como limitación |
| **React Native / Ionic / Capacitor / Expo** | `npm` ✅ | lockfiles de npm/yarn/pnpm | ✅ | Ya cubierto en cuanto haya yarn/pnpm; las partes nativas caen en Android/iOS |
| **.NET MAUI / Xamarin** | `NuGet` | `*.csproj`, `packages.lock.json` | ✅ | Plugin NuGet |
| **Unity** | NuGet (parcial) | `Packages/manifest.json`, `packages-lock.json` | ❌ El registro de Unity no tiene base de vulnerabilidades | Inventario + limitación declarada |

### 7.2 Frameworks

Un framework es **un paquete más** de su ecosistema (Spring → Maven, Laravel → Packagist, Django → PyPI, Angular → npm, Flutter → Pub). Cubrir el ecosistema es cubrir el framework. Además:

- **Fin de soporte (endoflife.date):** se detectan las versiones sin soporte de runtimes y frameworks (Node.js, Python, Django, Angular, Vue, Spring Boot, Laravel, Rails, PHP, Go, .NET, Kotlin, etc., según los productos que liste endoflife.date). Se obtiene de: `engines` en `package.json`, `.nvmrc`, `requires-python` / `.python-version`, `FROM` del Dockerfile, la versión del framework en el lockfile y `environment.sdk` de `pubspec.yaml`.

---

## 8. Alertas de salud (sección aparte)

No son vulnerabilidades: van en `report.alerts`, con su propio contador y sin afectar a `bySeverity`.

| Tipo | Fuente | Ejemplo | Nivel |
|---|---|---|---|
| `malware` | OSV `MAL-` | `expresss@1.0.0` es un paquete malicioso | **Crítico** (afecta al semáforo, ver 9) |
| `deprecated` | Registro | `request@2.88.2` deprecado por su autor | Aviso |
| `yanked` | Registro (PyPI, crates.io, RubyGems, pub.dev…) | la versión instalada fue retirada | Aviso alto |
| `eol` | endoflife.date | Django 3.2 sin soporte desde 2024-04 | Aviso alto |
| `unmaintained` | Scorecard / último release > 2 años | sin publicaciones ni mantenimiento | Aviso |
| `low-scorecard` | OpenSSF Scorecard | nota < 4/10 | Informativo |
| `license` | deps.dev | GPL/AGPL en un proyecto marcado como comercial | Aviso (configurable) |
| `unpinned-action` | GitHub Actions | `uses: x/y@main` en lugar de un SHA | Aviso |

`malware` es la única alerta que también cuenta como hallazgo de riesgo. Se muestra en los dos sitios **con el mismo ID**, y el conteo de vulnerabilidades la excluye para no contarla dos veces.

---

## 9. Nuevo modelo de riesgo (semáforo)

Sustituye a `riskOf(severity)`. El orden es fijo y se documenta en el ADR-013.

| Prioridad | Condición | Semáforo | Etiqueta |
|---|---|---|---|
| P0 | Paquete malicioso (`MAL-`) | 🔴 | "Malware: eliminar" |
| P1 | En CISA KEV | 🔴 | "Explotada activamente" |
| P2 | Severidad crítica/alta **y** (exploit público **o** EPSS ≥ 10 %) | 🔴 | "Alta y explotable" |
| P3 | Severidad crítica/alta | 🔴 | como hoy |
| P4 | Severidad media **y** (exploit público **o** EPSS ≥ 10 %) | 🔴 | "Media pero explotable" |
| P5 | Severidad media / desconocida | 🟡 | como hoy |
| P6 | Severidad baja | 🟢 | como hoy |

- Los umbrales (EPSS 10 %) son configurables y se justifican en el ADR.
- Sin datos de KEV, EPSS o exploits (fuente desactivada o caída), el modelo **cae al comportamiento actual** sin cambiar nada: no se rompe la compatibilidad.
- `sortFindings` ordena por prioridad y, después, por EPSS y CVSS.

---

## 10. Cambios en el modelo de datos

```ts
// domain/types.ts (cambios)
export type Ecosystem =
  | "npm" | "PyPI" | "Maven" | "Go" | "crates.io" | "NuGet" | "RubyGems" | "Packagist"
  | "Pub" | "Hex" | "CRAN" | "Bioconductor" | "Hackage" | "Julia" | "SwiftURL" | "CocoaPods"
  | "ConanCenter" | "GitHub Actions" | "Debian" | "Ubuntu" | "Alpine";

export type Resolution = "lockfile" | "exact-pin" | "deps-dev" | "registry-estimate" | "unknown";

export interface Dependency { /* … */ purl: string; license?: string }

export interface Vulnerability {
  /* … campos actuales … */
  severitySource: "nvd" | "vulnrichment" | "osv-cvss" | "osv-label" | "none";
  malicious?: boolean;
  kev?: { dateAdded: string; dueDate?: string; ransomware?: boolean };
  epss?: { score: number; percentile: number; date: string };
  exploits?: { source: "metasploit" | "exploit-db"; url: string }[];
  provenance: Partial<Record<"exists" | "cvss" | "cwe" | "fixed" | "kev" | "epss" | "exploits", string>>;
}

export interface HealthAlert {
  kind: "malware" | "deprecated" | "yanked" | "eol" | "unmaintained" | "low-scorecard" | "license" | "unpinned-action";
  dependency?: Dependency;
  product?: { name: string; version: string };   // para eol de runtimes/imágenes
  message: string;
  level: "critical" | "high" | "warning" | "info";
  source: string;
  url?: string;
}

export interface ScanReport {
  /* … */
  reportVersion: 2;                               // compatibilidad con el historial guardado
  alerts: HealthAlert[];
  sourcesStatus: Record<string, "ok" | "disabled" | "unavailable" | "partial">;
}
```

- **Compatibilidad:** los reportes v1 del historial (SQLite) se siguen leyendo. La web trata los campos que faltan como "sin datos", y la página *Compare* compara v1 con v2 sin errores.
- `docs/diccionario/DICCIONARIO_DATOS.md` se regenera con `npm run docs:datos`.

---

## 11. Cambios por aplicación (API, CLI, web, VS Code)

| App | Cambios |
|---|---|
| **core** | Registro de plugins, proveedores por papel, nuevo modelo de riesgo, `alerts`, `provenance`, `sourcesStatus` |
| **API** (`apps/api`) | Aceptar los nuevos manifiestos (`isManifestPath` sale del registro de plugins). Opciones `sources` y umbrales en `POST /api/scans`. Variables nuevas en `.env.example` (`OSS_INDEX_USER`, `OSS_INDEX_TOKEN`, `EPSS_ENABLED`…). Telemetría por fuente (aciertos/fallos de caché y errores por proveedor en la página Estado). Descarga diaria de KEV y exploits en segundo plano. |
| **CLI** (`apps/cli`) | `--sources`, `--format sarif|cyclonedx|spdx|json|html`, `--fail-on kev|malware|critical…`, `--offline` (solo caché) |
| **Web** (`apps/web`) | Filtro por ecosistema. Insignias **KEV**, **EPSS %**, **Exploit**, **Malware**. Pestaña "Salud" con las alertas. Panel de trazabilidad con `provenance`. Aviso "fuente X no disponible". Subida de los nuevos manifiestos. |
| **VS Code** (`apps/vscode`) | `manifiestos.ts` y los Quick Fix de cada formato nuevo (`pubspec.yaml`, `build.gradle.kts`, `libs.versions.toml`, `Cargo.toml`, `go.mod`, `composer.json`, `Gemfile`, `*.csproj`…). Diagnósticos para alertas de salud. El agente/skill recibe el nuevo modelo. |

---

## 12. Salidas e integración

| Salida | Para qué | Notas |
|---|---|---|
| **SARIF** | Subir los hallazgos de DepScan a GitHub Code Scanning (como Semgrep/Snyk) | Fácil; reutiliza `report` |
| **CycloneDX 1.6** (JSON) | SBOM estándar, con vulnerabilidades y VEX incluidos | Requiere el `purl` de cada dependencia |
| **SPDX 2.3** (JSON) | SBOM estándar alternativo | — |
| **VEX** (CycloneDX/OpenVEX) | Marcar "no me afecta" con justificación; DepScan respeta esas marcas en escaneos posteriores | Se guarda por proyecto en la BD y como archivo `.depscan-vex.json` en el repo |
| **Importar SBOM** | Analizar cualquier proyecto que ya tenga un CycloneDX/SPDX, aunque sea de un lenguaje sin parser propio | Amplía la cobertura "gratis": cualquier lenguaje con purl |
| **GitHub Action propia** | `uses: depscan/action@v1` en el CI de otros proyectos | Empaqueta la CLI |

---

## 13. Telemetría extendida y privacidad

> **Objetivo:** que la página **Estado** muestre todo dato relacionado con el funcionamiento y el uso de DepScan. Pasaría de **3 gráficos a 33 (+1000 %)** y de **11 indicadores a 66 (+500 %)**, siempre **agregados** y conforme a la **Ley N° 29733** (Perú) y su Reglamento (D.S. 016-2024-JUS).
>
> *Esta sección es una orientación técnica, no asesoría legal. Antes de abrir el servicio a usuarios reales, conviene que la revise alguien con formación jurídica.*

### 13.1 Estado actual (verificado en el código)

| Qué | Dónde | Estado |
|---|---|---|
| Página Estado: 3 gráficos (`ActivityChart`, `ScansChart`, `RiskBars`) y 11 tarjetas | `apps/web/src/pages/Status.tsx` | ✅ Existe; refresca cada 5 s |
| Contadores agregados (HTTP, escaneos, caché, sesiones) | `apps/api/src/telemetry.ts` | ✅ Agregados, no identifican a nadie |
| Series por minuto | `Telemetry` (memoria) | ⚠️ **Se pierden al reiniciar** el servidor |
| Acceso a `/api/metrics` y `/metrics` | `app.ts` L178–188 | ✅ Solo el administrador (`ADMIN_EMAILS`) o el `METRICS_TOKEN` |
| Datos personales en la BD | tablas `users`, `identities`, `sessions`, `scans.owner` | ⚠️ Sin política de privacidad ni plazos de conservación |
| IP en los logs | pino (`app.ts` L96) | ⚠️ Cookies y tokens se ocultan, pero la IP no |
| Borrar la cuenta (derecho de cancelación) | — | ❌ No existe |

### 13.2 Reglas de privacidad (obligatorias, igual que las de la sección 2)

1. **Solo agregados en la página Estado.** Ningún gráfico ni indicador muestra el email, el nombre ni el ID de un usuario.
2. **Umbral mínimo de 5 (k-anonimato).** No se muestra ningún grupo con menos de 5 usuarios o escaneos (se muestra "< 5").
3. **Nunca se guarda el contenido en la telemetría.** Ni nombres de repos privados, ni rutas, ni listas de dependencias de un usuario concreto. Los "top 10 de paquetes y CVE" se calculan **solo sobre paquetes públicos** y solo se muestran si aparecen en ≥ 5 proyectos distintos.
4. **Seudónimos.** Los eventos de uso llevan `HMAC(user_id, secreto)`, nunca el ID ni el email.
5. **Analíticas de producto opcionales.** Los eventos de uso de funciones (`feature_events`) solo se registran si el usuario aceptó en el aviso de consentimiento. Las métricas técnicas (latencia, errores, caché) no identifican a nadie y no requieren consentimiento.
6. **IP anonimizada.** En los logs y la telemetría se guarda la IP truncada (último octeto a 0 en IPv4, /48 en IPv6) o su hash.
7. **Conservación limitada.** Series por minuto 7 días → por hora 90 días → por día 1 año. Eventos de uso 90 días. Logs 30 días. Escaneos anónimos 30 días. Purga automática (como ya se hace con las sesiones).
8. **Extensión de VS Code.** Solo envía telemetría si `vscode.env.isTelemetryEnabled` es `true`, escucha `onDidChangeTelemetryEnabled` y nunca envía nombres de paquetes ni rutas (también lo exige la política del Marketplace).
9. **Registro de auditoría.** Cada consulta del administrador a la página Estado o a `/api/metrics` queda registrada (quién, cuándo, qué).

### 13.3 Cumplimiento legal (Ley 29733)

| Requisito | Implementación |
|---|---|
| Deber de información | Página **/privacidad** (web) y enlace en la extensión: qué datos, para qué, cuánto tiempo, quién los trata, transferencia internacional (Railway aloja fuera del Perú) y cómo ejercer los derechos |
| Consentimiento | Aviso de consentimiento para las analíticas de producto (aceptar/rechazar, revocable desde el menú de usuario) |
| Derecho de acceso | **"Descargar mis datos"**: `GET /api/me/export` → JSON con usuario, identidades (sin tokens), escaneos y eventos |
| Derecho de rectificación | Los datos vienen de GitHub/OAuth; se actualizan al volver a iniciar sesión |
| Derecho de cancelación | **"Eliminar mi cuenta"**: `DELETE /api/me` → borra en cascada `users`, `identities`, `sessions`, `scans` y `feature_events` del seudónimo |
| Derecho de oposición | Retirar el consentimiento de las analíticas en cualquier momento |
| Seguridad | Ya existe: tokens cifrados (`TokenCipher`), hash de sesiones, `redact` en logs. Se añaden: IP anonimizada y auditoría |
| Banco de datos personales | Inscripción ante la ANPD **si** el servicio deja de ser académico y se abre a usuarios reales |

### 13.4 Los 33 gráficos (3 actuales + 30 nuevos)

**Actuales (3):** actividad por minuto · escaneos por minuto · riesgo de los escaneos (rojo/ámbar/verde).

| # | Grupo | Gráfico | Tipo | Fuente de datos | Depende de la fase |
|---|---|---|---|---|---|
| 1 | HTTP | Latencia p50/p95/p99 en el tiempo | Líneas | `metrics_minute` | T |
| 2 | HTTP | Tasa de errores 4xx/5xx en el tiempo | Área | `metrics_minute` | T |
| 3 | HTTP | Peticiones por ruta | Barras horizontales | `metrics_minute` | T |
| 4 | HTTP | Reparto de códigos HTTP | Dona | `metrics_minute` | T |
| 5 | HTTP | Mapa de calor de peticiones por hora × día de la semana | Heatmap | `metrics_hour` | T |
| 6 | Escaneos | Histograma de la duración de los escaneos | Histograma | `scan_events` | T |
| 7 | Escaneos | Duración de cada uno de los 7 pasos | Barras apiladas | `scan_events.stages_json` | T |
| 8 | Escaneos | Escaneos por origen (web, GitHub, CLI, VS Code, API) en el tiempo | Área apilada | `scan_events` | T |
| 9 | Escaneos | Escaneos por ecosistema | Barras | `scan_events` | T (crece con 3–6) |
| 10 | Escaneos | Histograma del tamaño de los proyectos (n.º de dependencias) | Histograma | `scan_events` | T |
| 11 | Vulnerabilidades | Hallazgos por severidad en el tiempo | Área apilada | `finding_stats` | T |
| 12 | Vulnerabilidades | Top 10 paquetes vulnerables (públicos, ≥ 5 proyectos) | Barras horizontales | `finding_stats` | T |
| 13 | Vulnerabilidades | Top 10 CVE más detectados | Barras horizontales | `finding_stats` | T |
| 14 | Vulnerabilidades | Distribución del CVSS | Histograma | `finding_stats` | T |
| 15 | Vulnerabilidades | EPSS frente a CVSS | Dispersión | `finding_stats` | 2 |
| 16 | Vulnerabilidades | KEV, malware y exploits públicos en el tiempo | Líneas | `finding_stats` | 1–2 |
| 17 | Vulnerabilidades | Antigüedad de las vulnerabilidades detectadas (días desde su publicación) | Histograma | `finding_stats` | T |
| 18 | Remediación | Con versión segura / sin corrección / desconocido | Dona | `scan_events` | T |
| 19 | Remediación | Actualizaciones mayores frente a menores | Barras | `scan_events` | T |
| 20 | Remediación | Riesgo antes y después en proyectos que se vuelven a escanear | Slope / barras pareadas | `scan_events` (por `target_hash`) | T |
| 21 | Salud | Alertas por tipo (deprecated, yanked, EOL, abandonado, licencia, malware) | Barras | `alert_stats` | 1 y 7 |
| 22 | Salud | Runtimes y frameworks sin soporte | Barras horizontales | `alert_stats` | 7 |
| 23 | Fuentes | Latencia por fuente (OSV, NVD, KEV, EPSS, deps.dev, OSS Index…) | Líneas múltiples | `source_calls` | T (crece con 2–6) |
| 24 | Fuentes | Errores y disponibilidad por fuente en el tiempo | Área / timeline de estado | `source_calls` | T |
| 25 | Fuentes | Tasa de aciertos de la caché por fuente en el tiempo | Líneas | `source_calls` | T |
| 26 | Usuarios (agregado) | Usuarios activos por día y por semana (DAU/WAU) | Líneas | `feature_events` | T |
| 27 | Usuarios (agregado) | Retención por cohortes semanales | Heatmap | `feature_events` | T |
| 28 | Usuarios (agregado) | Uso de funciones (PDF, comparar, Quick Fix, exportar SBOM…) | Barras | `feature_events` | T |
| 29 | Infraestructura | Memoria y CPU en el tiempo | Líneas | `metrics_minute` | T |
| 30 | Infraestructura | Crecimiento de la BD por tabla | Área apilada | `db_stats_daily` | T |

**Disponibilidad:** 18 gráficos se pueden hacer **con los datos que ya existen** (solo hace falta persistirlos). Los otros 12 crecen o se habilitan con las fases 1–7 (ecosistemas, KEV/EPSS, alertas de salud, fuentes nuevas).

### 13.5 Los 66 indicadores (11 actuales + 55 nuevos)

| Grupo | Nuevos | Indicadores |
|---|---|---|
| HTTP | 6 | peticiones de hoy · peticiones/minuto actual · p99 actual · % de errores 5xx · ruta más lenta · respuestas 429 enviadas |
| Escaneos | 8 | escaneos del día · de la semana · del mes · duración media · duración p95 · % fallidos · ecosistema más escaneado · dependencias promedio por escaneo |
| Vulnerabilidades | 10 | CVE únicos vistos · críticas · altas · en KEV · malware detectado · con exploit público · EPSS medio · CVSS medio · CVE más frecuente · paquete más vulnerable |
| Remediación | 5 | % con versión segura · % sin corrección · % que requiere actualización mayor · Quick Fix aplicados (VS Code) · proyectos que pasaron de rojo a verde |
| Salud | 5 | paquetes deprecados · versiones retiradas (yanked) · componentes sin soporte (EOL) · dependencias abandonadas · licencias en riesgo |
| Fuentes | 8 | estado y última sincronización de: OSV · NVD · KEV · EPSS · deps.dev · OSS Index · endoflife.date · exploits |
| Caché | 3 | tamaño en MB · entradas por fuente · peticiones externas ahorradas |
| Usuarios (agregado) | 6 | usuarios totales · activos 24 h · activos 7 días · nuevos esta semana · sesiones anónimas vs. registradas · % con GitHub vinculado |
| Infraestructura | 4 | tamaño de la BD · versión y commit desplegados · tiempo en marcha · memoria |
| **Total** | **55** | |

### 13.6 Ampliación de la base de datos

Nueva migración en `apps/api/src/db.ts` (el array de migraciones ya existe):

| Tabla | Columnas principales | Conservación | Contiene datos personales |
|---|---|---|---|
| `metrics_minute` | `minute`, `requests`, `errors_4xx`, `errors_5xx`, `p50`, `p95`, `p99`, `by_route_json`, `by_status_json`, `rss_mb`, `cpu_pct` | 7 días | No |
| `metrics_hour` / `metrics_day` | igual, agregadas (job de compactación) | 90 días / 1 año | No |
| `scan_events` | `id`, `at`, `origin` (web/github/cli/vscode/api), `ecosystems_json`, `deps_total`, `deps_direct`, `duration_ms`, `stages_json` (7 pasos), `risk`, `by_severity_json`, `fix_status_json`, `major_bumps`, `failed`, `target_hash` (HMAC, para "antes/después") | 1 año | No (seudónimo del proyecto, sin nombre) |
| `finding_stats` | `day`, `ecosystem`, `package`, `vuln_id`, `severity`, `cvss`, `epss`, `kev`, `malware`, `exploit`, `published`, `projects` (conteo) | 1 año | No (solo paquetes públicos, umbral ≥ 5) |
| `alert_stats` | `day`, `kind`, `product`, `count` | 1 año | No |
| `source_calls` | `minute`, `source`, `calls`, `errors`, `timeouts`, `rate_limited`, `cache_hits`, `cache_misses`, `p50_ms`, `p95_ms`, `last_sync` | 7 días → agregado por hora 90 días | No |
| `feature_events` | `at`, `actor` (HMAC del usuario o de la sesión), `event` (`export_pdf`, `compare`, `quick_fix`, `sbom_export`…), `origin` | 90 días | **Sí (seudónimo)**: solo con consentimiento |
| `consents` | `user_id`, `kind` (`analytics`), `granted`, `at`, `policy_version` | Mientras exista la cuenta | Sí |
| `admin_audit` | `at`, `admin_user_id`, `action`, `target` | 1 año | Sí (del administrador) |
| `db_stats_daily` | `day`, `table`, `rows`, `bytes` | 1 año | No |

- **Índices:** por `minute`/`day`/`at` en todas las tablas y por `source` en `source_calls`.
- **Escritura en lote:** `Telemetry` acumula en memoria y vuelca a SQLite cada minuto (una transacción), para no frenar las peticiones.
- **Compactación y purga:** un job cada hora pasa de minuto a hora y de hora a día, y borra lo vencido.
- **`docs/diccionario/DICCIONARIO_DATOS.md`** se regenera con `npm run docs:datos`.

### 13.7 Cambios en el código

| Archivo | Cambio |
|---|---|
| `apps/api/src/telemetry.ts` | Medir los 7 pasos (con el `onProgress` que ya existe), latencia por fuente (decorando cada proveedor, igual que `instrumentCache`), CPU, volcado a SQLite |
| `apps/api/src/db.ts` | Migración con las tablas de 13.6, `stats()` ampliado, purga y compactación, `exportUser()`, `deleteUser()` |
| `apps/api/src/app.ts` (o `routes/` tras la reorganización) | `GET /api/metrics?range=1h|24h|7d|30d|1y`, `GET /api/me/export`, `DELETE /api/me`, `POST /api/me/consent`, auditoría en las rutas de métricas, IP anonimizada en el serializador de pino |
| `apps/api/src/telemetry.ts` `toPrometheus` | Exportar también las métricas nuevas (para Grafana) |
| `apps/web/src/pages/Status.tsx` | Dividir en pestañas: **Resumen · Tráfico · Escaneos · Vulnerabilidades · Remediación · Salud · Fuentes · Usuarios · Infraestructura**; selector de rango temporal; los 30 gráficos y 55 indicadores |
| `apps/web/src/pages/Privacy.tsx` | **Nueva**: política de privacidad |
| `apps/web/src/components/ConsentBanner.tsx` | **Nuevo**: aviso de consentimiento |
| `apps/web/src/components/UserMenu.tsx` | "Descargar mis datos", "Eliminar mi cuenta", "Preferencias de privacidad" |
| `apps/vscode/src/` | Telemetría opcional respetando `isTelemetryEnabled` (Quick Fix aplicados, escaneos desde el editor) |
| `scripts/telemetria-demo.mjs` | Generar datos de demostración para los 33 gráficos |

### 13.8 Criterios de aceptación

- Los 33 gráficos y 66 indicadores se ven con datos de `telemetria-demo.mjs` y con datos reales.
- Los datos **sobreviven a un reinicio** del servidor.
- Ningún endpoint de métricas devuelve emails, nombres, IDs de usuario, nombres de repos privados ni grupos de menos de 5.
- `DELETE /api/me` borra todos los datos del usuario (prueba que comprueba cada tabla).
- `GET /api/me/export` devuelve todos sus datos y ningún token.
- Sin consentimiento, `feature_events` no recibe ninguna fila de ese usuario.
- La extensión no envía nada con la telemetría de VS Code desactivada.
- Con la telemetría ampliada, la latencia p95 de `POST /api/scans` no empeora más de un 5 %.

---

## 14. Fases, entregables y criterios de aceptación

Los esfuerzos son **estimaciones en días-persona** para orientarse, no compromisos.

| Fase | Contenido | Esfuerzo | Criterio de aceptación |
|---|---|---|---|
| **0. Base** | Registro de plugins de ecosistema (npm y PyPI migrados sin cambiar su comportamiento); proveedores por papel; `provenance`, `sourcesStatus`, `reportVersion`; quitar los `"npm"`/`"PyPI"` escritos en el código | 4–6 | **Las 251 pruebas actuales pasan sin modificarlas**; cobertura ≥ 80 %; benchmark igual al de 2026-10-13 |
| **1. Mejoras sobre lo existente** | Malware `MAL-` como alerta crítica; deprecated/yanked de la versión instalada; `report.alerts`; pestaña Salud | 2–3 | Fixtures con `MAL-`, `deprecated` y `yanked` detectados; las vulnerabilidades no se cuentan dos veces |
| **2. Priorización** | KEV, EPSS, Vulnrichment (respaldo de NVD), Exploit-DB, Metasploit; nuevo semáforo (ADR-013) | 4–5 | Sin estas fuentes, el reporte es idéntico al actual; con ellas, el orden P0–P6 se cumple; prueba de "fuente caída → escaneo OK" |
| **3. JS y Python completos** | `yarn.lock` v1/Berry, `pnpm-lock.yaml`, `bun.lock`, `poetry.lock`, `Pipfile.lock`, `uv.lock`, `pyproject.toml`, `pdm.lock` | 5–7 | Mismo resultado que con `package-lock.json` en un proyecto equivalente; benchmark contra osv-scanner |
| **4. Ecosistemas fáciles** | Pub (**Flutter**), Go, Cargo, Composer, RubyGems, Hex, CRAN, Julia | 8–10 | Un fixture real por ecosistema; comparador con los casos de prueba oficiales de cada formato |
| **5. Java/Kotlin/Android y .NET** | deps.dev como resolutor; `pom.xml`, Gradle (`libs.versions.toml`, `gradle.lockfile`, `build.gradle(.kts)` en modo estimación), sbt/deps.edn; NuGet (`packages.lock.json`, `*.csproj`, `Directory.Packages.props`) | 10–14 | Proyecto Android de ejemplo con transitivas resueltas por deps.dev; resolución marcada como `deps-dev` / `registry-estimate` |
| **6. iOS y resto** | `Package.resolved` (SwiftURL), `Podfile.lock` + OSS Index, Hackage, ConanCenter | 5–7 | OSS Index solo se consulta para CocoaPods (prueba que lo garantiza) |
| **7. Salud y cumplimiento** | endoflife.date (runtimes, frameworks, imágenes base), Scorecard, licencias | 4–5 | Alertas en su sección; no alteran `bySeverity` |
| **8. CI e infraestructura** | GitHub Actions (vulnerables + sin fijar por SHA); `Dockerfile` (`FROM`: fin de soporte) | 3–4 | Reconoce los propios workflows de DepScan |
| **9. Salidas** | SARIF, CycloneDX, SPDX, VEX, importar SBOM, GitHub Action | 6–8 | SBOM validado con el esquema oficial; SARIF aceptado por `upload-sarif` |
| **10. Avanzado** | Alcanzabilidad en Go (símbolos de OSV) | 5+ | Opcional |
| **P. Privacidad** (antes de T) | Página /privacidad, aviso de consentimiento, `GET /api/me/export`, `DELETE /api/me`, IP anonimizada en logs, plazos de conservación y purga, auditoría del administrador (sección 13.2–13.3) | 3–4 | Criterios de 13.8 referidos a privacidad |
| **T. Telemetría extendida** | Tablas de 13.6, volcado y compactación, medición de los 7 pasos y de cada fuente, página Estado con 9 pestañas, **30 gráficos y 55 indicadores nuevos**, Prometheus ampliado, telemetría opcional en VS Code | 8–10 | Criterios de 13.8 |
| **Transversal** | Web, VS Code (Quick Fix por formato), telemetría por fuente, documentación RUP/ADR, benchmark ampliado | en cada fase | Cada fase deja web, CLI, API y extensión funcionando |

**Total orientativo:** unos 66–89 días-persona. Orden recomendado: **0 → P → T → 1 → 2** (la base, la privacidad y la telemetría primero, para medir el efecto de todas las fases siguientes), luego **3 → 4 → 5 → 6**, y al final **7 → 8 → 9 → 10**. Los 18 gráficos que dependen solo de los datos actuales se entregan en T; los otros 12 se van completando a medida que llegan las fases 1–7. Cada fase va en su propio commit o PR.

---

## 15. Estrategia de pruebas

1. **Pruebas de no regresión (Fase 0):** las 251 pruebas actuales y el benchmark son la referencia; no se modifican para que pasen.
2. **Por plugin:**
   - Fixtures reales en `tests/fixtures/<ecosistema>/`.
   - Pruebas del parser con casos raros: lockfiles viejos, comentarios, workspaces, monorepos.
   - **Comparadores probados con los casos oficiales** de cada formato (orden de versiones de Maven, NuGet, Gem, Composer, PVP…).
3. **Por proveedor:**
   - Respuestas grabadas (sin internet) y pruebas de contrato del formato.
   - Casos de fuente caída, lenta (timeout), con límite de peticiones (429) y con datos corruptos: el escaneo **termina** y `sourcesStatus` lo refleja.
4. **Pruebas de las reglas (sección 2):**
   - Una fuente que enriquece no crea hallazgos.
   - No hay duplicados por alias aunque dos fuentes describan la misma falla.
   - La precedencia de la sección 5 se cumple dato por dato.
   - Las alertas no suman a `bySeverity`.
5. **Integración/sistema:** escaneo por API y CLI de un monorepo con varios ecosistemas a la vez.
6. **UI/BDD:** nuevas funcionalidades `.feature` (por ejemplo: "Ver que una vulnerabilidad se explota activamente", "Ver alertas de salud", "Escanear un proyecto Flutter").
7. **Mutación (Stryker):** incluir los comparadores nuevos y el modelo de riesgo.
8. **Benchmark ampliado:** un repo de ejemplo por ecosistema, comparado contra osv-scanner (y Snyk donde se pueda).
9. **Telemetría y privacidad:**
   - Integración: volcado a SQLite, compactación, purga y persistencia tras reiniciar.
   - Una prueba por regla de privacidad (13.2): sin datos personales en `/api/metrics`, umbral de 5, sin `feature_events` sin consentimiento, IP truncada en los logs.
   - `DELETE /api/me` y `GET /api/me/export` comprobados tabla por tabla.
   - BDD: "Ver la telemetría por pestañas", "Eliminar mi cuenta", "Rechazar las analíticas".
   - Rendimiento: la p95 de `POST /api/scans` no empeora más del 5 %.

---

## 16. Riesgos y mitigaciones

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Límites de peticiones (NVD, deps.dev, OSS Index, GitHub) | Escaneos lentos o incompletos | Consultas en lote (OSV, EPSS), caché SQLite, `mapLimit`, descarga diaria de KEV/exploits, circuit breaker |
| Una API cambia de formato o de condiciones de uso | La fuente deja de funcionar | Validación del esquema, `sourcesStatus: "unavailable"`, pruebas de contrato, cada fuente desactivable |
| Datos contradictorios entre fuentes | Confusión para el usuario | Precedencia fija (sección 5) + `provenance` visible |
| Comparador de versión incorrecto en un ecosistema nuevo | Remediación errónea (la detección no se ve afectada, la hace OSV) | Casos de prueba oficiales, mutación, marcar `verified: false` si hay dudas |
| Gradle/Maven sin lockfile | Versiones estimadas | `Resolution: "deps-dev" | "registry-estimate"` visible en el reporte; recomendar `gradle dependencies --write-locks` |
| Reportes más grandes (alertas, provenance) | Historial pesado, PDF largo | Compresión en la BD, paginación en la web, resumen en el PDF |
| Más superficie de ataque (más archivos subidos) | Parsers con entradas maliciosas | Límites de tamaño (ya existe `MAX_FILE_BYTES`), parsers sin `eval`, YAML/TOML/XML en modo seguro (sin entidades XML externas), fuzzing básico |
| La telemetría expone datos personales o confidenciales | Incumplir la Ley 29733; pérdida de confianza | Reglas de 13.2 con pruebas automáticas, solo agregados, umbral de 5, seudónimos, auditoría del administrador |
| La telemetría ralentiza la API o hace crecer mucho la BD | Peor rendimiento, más costo en Railway | Escritura en lote cada minuto, compactación minuto → hora → día, purga, índices, prueba de rendimiento |
| Alcance demasiado grande | No terminar | Fases independientes: cada una deja el producto mejor que antes y se puede parar en cualquiera |

---

## 17. Limitaciones que se declaran

- **C/C++:** solo se cubre lo que se gestiona con Conan (y parcialmente vcpkg). El código copiado dentro del repo no se detecta.
- **Gradle/Maven sin lockfile:** las versiones son una estimación (deps.dev / registro).
- **Flutter, Swift y CocoaPods:** hay pocos avisos publicados en el mundo; un resultado limpio no garantiza que no haya problemas.
- **Carthage, Unity, binarios sueltos (`.jar`, `.dll`, `.aar`, `.framework`) y SDKs propietarios:** sin base pública; solo inventario.
- **Imágenes Docker:** solo la versión de la imagen base y su fin de soporte; los paquetes del sistema requieren analizar la imagen construida.
- **No es un SAST ni un detector de secretos ni un analizador de IaC:** eso lo hacen Semgrep, Gitleaks y Checkov, y queda fuera del enfoque de DepScan.

---

## 18. ADRs a redactar

| ADR | Decisión |
|---|---|
| ADR-013 | Modelo de riesgo con KEV/EPSS/exploits/malware (orden P0–P6 y umbrales) |
| ADR-014 | Arquitectura de plugins de ecosistema y proveedores por papel |
| ADR-015 | Precedencia de fuentes y `provenance` (actualiza ADR-001) |
| ADR-016 | deps.dev como resolutor para Maven/Gradle/NuGet (y por qué no se ejecuta Gradle en el servidor) |
| ADR-017 | OSS Index solo para ecosistemas sin OSV (CocoaPods) |
| ADR-018 | Comparadores nuevos: propios vs. librerías (extiende ADR-003) |
| ADR-019 | Alertas de salud separadas de las vulnerabilidades |
| ADR-020 | Formatos de salida: SARIF, CycloneDX, SPDX, VEX |
| ADR-021 | Telemetría persistente: tablas, compactación y conservación (por qué SQLite y no Prometheus/Grafana como única fuente) |
| ADR-022 | Privacidad: solo agregados, umbral de 5, seudónimos con HMAC, consentimiento para analíticas y derechos ARCO |

También se actualizan `docs/diccionario/DICCIONARIO_DATOS.md`, `README.md` y los documentos RUP FD03 (requisitos), FD04 (arquitectura) y FD05 (informe final).

---

## 19. Pendientes de verificar antes de implementar

Estos datos se citan de memoria y **deben confirmarse en la documentación oficial** antes de la fase que los usa:

- [x] Lista exacta de ecosistemas de OSV y sus nombres (`Pub`, `SwiftURL`, `ConanCenter`, `GitHub Actions`, `Julia`, `Bioconductor`…) y su cobertura real. *Comprobado en vivo (2026-12-13): `CocoaPods` no existe en OSV y `GitHub Actions` solo responde consultando por paquete, sin versión (ADR-017, ADR-019).*
- [x] Condiciones actuales de OSS Index (registro, límites, cobertura de CocoaPods). *Comprobado en vivo: sin credenciales responde 401; se usan `OSSINDEX_USER` y `OSSINDEX_TOKEN` (ADR-017).*
- [x] Endpoints y límites de deps.dev v3 (dependencias resueltas, licencias, Scorecard). *Usados en vivo en las fases 5 y 7 (ADR-016, ADR-018).*
- [ ] Formato actual del feed KEV y de la API de EPSS (tamaño del lote).
- [ ] Forma de consumir CISA Vulnrichment (contenedor ADP en los registros CVE).
- [ ] Ubicación y formato de los metadatos de Exploit-DB y Metasploit, y su licencia de uso.
- [x] Versión vigente de la API de endoflife.date y lista de productos (Flutter, Kotlin, Spring Boot…). *API v1 comprobada en vivo: 999 identificadores purl, 152 de Docker; no hay datos de Flutter ni Dart (ADR-018).*
- [ ] Formatos de `bun.lock`, `uv.lock` y Yarn Berry en sus versiones actuales.
- [ ] Términos de uso de cada API para uso académico y en un servicio desplegado (Railway).
- [ ] Requisitos vigentes de la Ley 29733 y del D.S. 016-2024-JUS: deber de información, consentimiento, transferencia internacional, inscripción del banco de datos ante la ANPD y notificación de incidentes.
- [ ] Región de los servidores de Railway del proyecto (para declarar la transferencia internacional).
- [ ] Política de telemetría del Marketplace de VS Code (`isTelemetryEnabled`).
