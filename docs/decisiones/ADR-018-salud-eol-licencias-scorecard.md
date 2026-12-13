# ADR-018 — Salud y cumplimiento: fin de soporte, licencias y OpenSSF Scorecard

- **Estado:** aceptado (Fase 7 del plan de ampliación)
- **Fecha:** 2026-12-13

## Contexto

Una dependencia sin CVE también puede ser un riesgo: un framework o runtime sin soporte (ya no recibe parches), un
paquete abandonado o una licencia incompatible con cómo se distribuye el software. El plan (§8) define los tipos de
alerta `eol`, `unmaintained`, `low-scorecard` y `license`, que ya existían en el modelo desde la Fase 1 pero no se
generaban. La regla 5 del plan exige que estas alertas vayan aparte y no cambien la severidad de las
vulnerabilidades.

Se comprobó en vivo (2026-12-13):

- **endoflife.date API v1** publica `/identifiers/purl`: 999 identificadores purl (`pkg:pypi/django`,
  `pkg:npm/%40angular/core`, `pkg:maven/org.springframework.boot/spring-boot`…) con su producto, y
  `/products/{id}` con los ciclos (`isEol`, `eolFrom`, `latest`). Los ciclos se nombran por versión mayor o
  mayor.menor (`26`, `3.13`, `1.9.3`).
- **deps.dev v3** devuelve las licencias SPDX de cada versión (`GetVersion`) y el repositorio de origen
  (`relatedProjects` con `SOURCE_REPO`); `GetProject` devuelve su OpenSSF Scorecard con la nota global y el
  chequeo `Maintained`.

## Decisión

1. **Fin de soporte de frameworks:** cada dependencia se traduce a su purl sin versión y se busca en el índice de
   endoflife.date, que se descarga una vez (unos 140 KB, caché de 24 h). No se mantiene una tabla propia de
   productos. El ciclo es el prefijo más largo por puntos de la versión instalada.
2. **Fin de soporte de runtimes:** se leen los archivos que declaran la versión del runtime: `.nvmrc`,
   `.node-version`, `.python-version`, `runtime.txt`, `.ruby-version`, `global.json` y `.tool-versions` (versión
   **fijada**), y `engines.node`, `requires-python` o el `python` de Poetry, `require.php`, la directiva `go` (o
   `toolchain`), `ruby` del Gemfile y el `TargetFramework` de .NET (versión **mínima** declarada). Estos archivos se
   cargan (`isProjectFile`) pero no cuentan como manifiestos.
3. **Niveles:** `high` si el ciclo ya terminó y es una dependencia directa o un runtime fijado; `warning` si lo trae
   una transitiva o si el soporte termina en menos de 90 días; `info` si el proyecto solo declara compatibilidad
   mínima con una versión sin soporte. Hay una sola alerta por producto y ciclo (la de mayor nivel), con la versión
   vigente más reciente como sugerencia.
4. **Licencias y Scorecard** solo de las dependencias **directas de producción** (máximo 150 por escaneo), en los
   ecosistemas que deps.dev cubre (npm, PyPI, Maven, crates.io, Go y NuGet). Las licencias se clasifican en
   permisivas (sin alerta), copyleft débil (`info`), copyleft fuerte (`warning`) y con restricciones de uso en red o
   comerciales como AGPL o SSPL (`high`). En una expresión SPDX, con `OR` se toma la alternativa más permisiva y con
   `AND` la más restrictiva. El texto indica qué revisar; no es asesoría legal.
5. **Scorecard:** `unmaintained` (`warning`) si el chequeo `Maintained` es 0 (sin actividad en 90 días o
   archivado); si no, `low-scorecard` (`info`) con nota global menor que 4.
6. Todo cuelga de la opción `health` (CLI `--no-health`). endoflife.date se apaga con `SOURCES_OFF=endoflife` y
   deps.dev con `SOURCES_OFF=depsdev` o `--no-depsdev`. Si una fuente falla, el escaneo sigue y su estado queda en
   `sourcesStatus` (`endOfLife`, `depsDev`).

## Consecuencias

- Las alertas aparecen en la web, la CLI, el PDF y el HTML sin tocar `summary.bySeverity`, y alimentan las métricas
  de salud de la Fase T (alertas por tipo y productos sin soporte).
- Cuando deps.dev publica la licencia como `non-standard` (por ejemplo, mysqlclient en PyPI), no se puede clasificar y
  no genera alerta.
- endoflife.date no tiene productos para Flutter, Dart ni Java genérico: esos SDK no se revisan.
