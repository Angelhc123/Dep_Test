# ADR-019 — CI e infraestructura: GitHub Actions e imágenes de contenedor

- **Estado:** aceptado (Fase 8 del plan de ampliación)
- **Fecha:** 2026-12-13

## Contexto

Los workflows de CI ejecutan acciones de terceros con acceso al código y a los secretos del repositorio. En 2025, la
acción `tj-actions/changed-files` se comprometió moviendo sus etiquetas a código malicioso. Los Dockerfile, por su
parte, fijan imágenes base (runtime y sistema operativo) que dejan de recibir parches. El plan pide cubrir ambos y
que DepScan reconozca sus propios workflows.

Se comprobó en vivo (2026-12-13) que OSV tiene los avisos del ecosistema `GitHub Actions` (por ejemplo,
GHSA-mrrh-fwg8-r2c3: `introduced 0`, `fixed 46.0.1`), pero **su consulta por versión no evalúa rangos en este
ecosistema**: `tj-actions/changed-files` 45.0.0 devuelve una lista vacía. La consulta por paquete, sin versión, sí
devuelve los avisos.

## Decisión

1. **Plugin `GitHub Actions`:** lee los `uses:` de `.github/workflows/*.yml` y de las acciones compuestas
   (`action.yml`), y omite las acciones locales (`./…`) y `docker://`. El nombre es `dueño/repo` sin la subruta.
   La versión sale de la etiqueta (`v4.1.2`) o, si está fijada por SHA, del comentario `# v4.1.2`. Las ramas y los
   SHA sin comentario quedan sin versión.
2. **Descubrimiento por paquete** (`discovery: "osv-package"`): se piden todos los avisos de cada acción
   (`queryPackage`, con caché) y los rangos se evalúan con el comparador propio. Nada de este ecosistema va a la
   consulta por lote.
3. **Etiquetas flotantes** (`v4`, `v4.1`): apuntan a la última versión de su línea, así que se evalúan en su extremo
   superior (`4.999999.999999`) y no se dan por vulnerables si la línea ya recibió la corrección.
4. **Rangos abiertos de líneas antiguas:** GitHub publica las líneas sin corrección como un rango abierto
   (GHSA-vqf5-2xx6-9wfm: `2.26.11+` y `3.26.11–3.28.3`), que según la regla de OSV abarcaría también la línea 3.
   Cada rango abierto se cierra donde empieza el siguiente rango del mismo aviso. Sin esto, el propio
   `github/codeql-action@v3` de DepScan daba un falso positivo.
5. **Alerta `unpinned-action`:** una rama da `warning` (ejecuta código nuevo sin aviso); una etiqueta de terceros
   da `info` (se puede mover). Las acciones de GitHub (`actions/*`, `github/*`) con etiqueta y las fijadas por SHA
   no generan alerta.
6. **Imágenes de contenedor:** `FROM` de `Dockerfile`, `Containerfile` y sus variantes (`Dockerfile.prod`,
   `api.Dockerfile`), sin las etapas previas del mismo archivo, e `image:` de `docker-compose.yml` y `compose.yaml`.
   El producto se busca por `pkg:docker/library/<imagen>` en el índice de endoflife.date. Para las imágenes
   oficiales que ese índice no lista (ubuntu, debian, alpine, nginx, php, mongo…) hay una tabla corta. Las
   etiquetas con nombre en código (`debian:bookworm`, `ubuntu:jammy`) se cruzan con el `codename` de cada ciclo.
   `latest`, `lts`, las variables (`${BASE}`) y otros registros se omiten.
7. El lector de disco entra en `.github/` (las demás carpetas ocultas se siguen ignorando).

## Consecuencias

- Al escanear el propio repositorio de DepScan se leen 4 workflows con 19 usos de acciones; se avisa de
  `snyk/actions@master` (rama) y de dos acciones de terceros fijadas por etiqueta, sin falsos positivos.
- Los paquetes del sistema dentro de una imagen (dpkg, apk) no se analizan: haría falta construir la imagen, lo que
  queda fuera del alcance del servidor web. Solo se revisa el fin de soporte de la imagen.
