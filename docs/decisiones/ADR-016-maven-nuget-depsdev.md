# ADR-016 — Maven/Gradle y NuGet, con deps.dev como resolutor de transitivas

- **Estado:** aceptado (Fase 5 del plan de ampliación)
- **Fecha:** 2026-12-13

## Contexto

Java, Kotlin, Android, Scala y Clojure usan el ecosistema `Maven` de OSV; .NET usa `NuGet`. Gradle y Maven son
programas: lo que instalan depende de plugins, BOM, POM padres y resolución de conflictos, y casi nunca hay
lockfile. Ejecutar Gradle en el servidor no es aceptable (ejecutaría código del usuario).

## Decisión

1. **Lectura estática** de `pom.xml` (propiedades, `dependencyManagement`, ámbitos), `build.gradle(.kts)`
   (cadenas, argumentos con nombre, `platform()`, variables y `gradle.properties`, referencias `libs.*` del catálogo
   `gradle/libs.versions.toml`, incluidos bundles), `build.sbt` (`%%` con `scalaVersion`), `deps.edn` y
   `project.clj`. Las dependencias cuya versión viene de un BOM, del POM padre o de un plugin quedan **sin versión**
   y con un aviso: no se inventan.
2. **`gradle.lockfile` manda** si existe (resolución `lockfile`, con todas las transitivas).
3. **Sin lockfile, deps.dev** (`GET /v3/systems/maven/packages/{g:a}/versions/{v}:dependencies`) da el grafo
   resuelto de cada directa. Sus transitivas se marcan con la resolución nueva **`deps-dev`**, con cadena y
   `requiredBy`. Si dos directas traen el mismo paquete gana la versión más alta (como Gradle) y producción gana a
   desarrollo. Si deps.dev falla, el escaneo sigue con las directas y la fuente queda `partial`.
4. **NuGet:** `packages.lock.json` (grafo completo) o, sin él, solo las referencias directas de `*.csproj` y
   `packages.config`, con versiones centrales de `Directory.Packages.props`. deps.dev **no** resuelve NuGet
   (comprobado: "dependencies not found"). Una versión sola en NuGet es un mínimo, pero NuGet instala la más baja
   que lo cumple: se toma como exacta.
5. **Versiones:** orden de Maven (`alpha < beta < milestone < rc < snapshot < final < sp`, `1.0 = 1`) y notación de
   intervalos `[a,b)` compartida con NuGet.
6. **Registros:** Maven Central (`maven-metadata.xml`) y la API de registro de NuGet (versiones retiradas del listado
   y deprecaciones con paquete alternativo).
7. deps.dev se apaga con `SOURCES_OFF=depsdev` (API) o `--no-depsdev` (CLI).

## Consecuencias

- Las transitivas `deps-dev` son una aproximación: la web y los reportes las marcan "según deps.dev".
- Los proyectos Spring Boot sin versiones explícitas necesitan `gradle.lockfile` o `mvn dependency:tree` para un
  análisis completo; el aviso lo indica.
