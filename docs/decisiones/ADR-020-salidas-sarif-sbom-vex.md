# ADR-020 — Formatos de salida: SARIF, CycloneDX, SPDX y VEX, importación de SBOM y GitHub Action

- **Estado:** aceptado (Fase 9 del plan de ampliación)
- **Fecha:** 2026-12-13

## Contexto

Hasta la Fase 8, los resultados de DepScan solo salían como tabla, JSON propio, HTML y PDF. Para integrarse con el
resto de herramientas de seguridad hacen falta formatos estándar: **SARIF** para GitHub Code Scanning (donde ya
publican Semgrep y Snyk en el workflow de calidad), **SBOM** (CycloneDX y SPDX, que piden cada vez más clientes y
normativas) y **VEX**, para que un equipo declare que una falla no le afecta sin que reaparezca en cada escaneo.
Además, un SBOM ajeno permite analizar proyectos de lenguajes sin parser propio.

## Decisión

1. **Package URL** (`report/purl.ts`) como identificador común. Cada segmento del nombre va codificado
   (`pkg:npm/%40angular/core@15.0.0`), Maven usa `grupo/artefacto` y PyPI se normaliza según purl-spec. La
   conversión inversa (`fromPurl`) usa el `purlType` de cada plugin.
2. **SARIF 2.1.0:** una regla por falla, con `security-severity` igual al CVSS (o un valor representativo de su
   severidad) y las etiquetas del ecosistema. Un resultado por dependencia afectada, anclado a su manifiesto, con
   el purl como ubicación lógica y una huella estable (`ecosistema|nombre|versión|ID`) para que GitHub no duplique
   la alerta entre escaneos.
3. **CycloneDX 1.6:** componentes únicos por purl (producción gana a desarrollo; `scope` optional/required), el
   grafo de dependencias (la raíz pide las directas y cada transitiva cuelga de su `requiredBy`) y las
   vulnerabilidades con fuente, alias, CVSS (`CVSSv31`, `CVSSv4`…), CWE, recomendación y a qué componentes afectan.
   Las fallas suprimidas por VEX se conservan con su `analysis` (`not_affected` o `resolved`, con la justificación
   traducida).
4. **SPDX 2.3:** paquete raíz (`DESCRIBES`), un paquete por purl con `externalRefs` de tipo purl y las relaciones
   `DEPENDS_ON`. Las de desarrollo se expresan al revés (`DEV_DEPENDENCY_OF`), como pide la especificación. Las
   licencias quedan en `NOASSERTION`: solo se consultan para las directas (Fase 7) y no se inventan.
5. **VEX como entrada:** `.depscan-vex.json`, `*.openvex.json` o `*.vex.json` del propio proyecto, en formato OpenVEX
   0.2 o con el análisis VEX de CycloneDX. Una declaración `not_affected` o `fixed` suprime la falla si coincide
   por ID o alias y por purl (sin versión, para todas las versiones; con versión, solo esa). `affected` y
   `under_investigation` no suprimen nada. La falla suprimida sale de los hallazgos **antes** de calcular el resumen
   y queda en `report.suppressed`, visible en la web, la CLI, el HTML y el SBOM: nunca se oculta sin dejar rastro.
   Un VEX mal formado se avisa y no se aplica.
6. **Plantilla OpenVEX de salida** (`-f openvex`): una declaración `under_investigation` por falla y paquete, lista
   para editar y guardar como `.depscan-vex.json`.
7. **Importar SBOM:** `bom.json`, `sbom.json`, `*.cdx.json`, `*.cyclonedx.json`, `*.spdx.json` y `*.sbom.json` se
   leen como manifiestos (resolución `sbom`). Las directas salen del grafo del SBOM (o, sin grafo, todas). Los tipos
   de purl sin plugin (por ejemplo `deb`) se avisan. Lo que ya salió de un lockfile del mismo proyecto no se repite,
   y el SBOM solo cuenta como manifiesto si aporta algo nuevo.
8. **Dónde se ofrece:** CLI (`-f sarif|cyclonedx|spdx|openvex`), API
   (`GET /api/scans/:id/export/:format`, con eventos de uso `export_*` sujetos al consentimiento de la Fase P) y web
   (menú "Exportar SBOM / SARIF" y tarjeta "Suprimidas por VEX").
9. **GitHub Action** (`action.yml` en la raíz, compuesta): instala y compila solo el núcleo y la CLI, escanea con
   `--fail-on`, escribe el SARIF antes de devolver el código de salida, lo sube con
   `github/codeql-action/upload-sarif` aunque el job falle y, opcionalmente, genera el SBOM.

## Validación

Con el escaneo real del propio repositorio (849 dependencias, 158 resultados y 67 reglas), las tres salidas se
validaron contra los esquemas oficiales: CycloneDX `bom-1.6.schema.json`, SPDX `spdx-schema.json` v2.3 y SARIF
`sarif-schema-2.1.0.json` (OASIS, errata 01). Las tres son válidas. Los esquemas no se copian al repositorio; las
pruebas unitarias cubren la estructura y una prueba de sistema ejecuta la CLI compilada con cada formato.

## Consecuencias

- La aceptación final de un SARIF la decide GitHub al subirlo: queda por comprobar en un workflow real con
  `security-events: write`.
- El VEX vive en el repositorio del proyecto (versionado y revisable en un pull request). No se guarda en la base de
  datos de DepScan.
