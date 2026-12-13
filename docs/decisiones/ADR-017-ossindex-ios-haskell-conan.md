# ADR-017 — iOS, Haskell y C/C++, con OSS Index solo para CocoaPods

- **Estado:** aceptado (Fase 6 del plan de ampliación)
- **Fecha:** 2026-12-13

## Contexto

Con la Fase 6 se cubren iOS/macOS (Swift Package Manager y CocoaPods), Haskell, C/C++ con Conan y los paquetes de
Bioconductor de R. Se comprobó contra la API de OSV (2026-12-13) que `SwiftURL`, `Hackage`, `ConanCenter` y
`Bioconductor` son ecosistemas válidos (por ejemplo, swift-nio 2.29.0 devuelve 4 avisos y aeson 1.5.6.0
devuelve 2), pero **`CocoaPods` no existe en OSV** ("invalid ecosystem"). La regla 2 del plan exige que una sola
fuente descubra vulnerabilidades en cada ecosistema, para que no se contradigan ni se repitan.

## Decisión

1. **Cada plugin declara su fuente de descubrimiento** (`discovery`). Es `"osv"` por defecto y `"ossindex"` solo
   en CocoaPods. `scanProject()` reparte las consultas: lo que es de OSS Index nunca se envía a OSV y viceversa. Una
   prueba garantiza que CocoaPods es el único ecosistema con OSS Index.
2. **OSS Index** (`POST /api/v3/component-report` con purl `pkg:cocoapods/Nombre@versión`) requiere usuario y token
   (gratis con registro; comprobado: sin credenciales responde 401). Sin `OSSINDEX_USER` y `OSSINDEX_TOKEN`, no se
   crea el cliente y el reporte avisa qué pods quedaron sin verificar. Si falla, la fuente queda `unavailable` y el
   escaneo sigue. Se apaga con `SOURCES_OFF=ossindex`.
3. **Sus informes se traducen al formato de OSV** (CVE como ID, vector CVSS, CWE y referencias). Así la
   deduplicación, la severidad, KEV/EPSS y la prioridad funcionan igual. Como OSS Index responde por versión y no da
   rangos, el aviso marca afectada solo la versión consultada y no trae versión corregida: la remediación de
   CocoaPods sale del registro (trunk.cocoapods.org).
4. **Swift:** `Package.resolved` v1, v2 y v3 (también dentro de `*.xcodeproj`) y `Package.swift`. El nombre en OSV es
   la URL del repositorio sin esquema ni `.git` (`github.com/apple/swift-nio`); los paquetes fijados a una rama o un
   commit se omiten con aviso. No hay registro central, así que no se revisan versiones retiradas.
5. **CocoaPods:** `Podfile.lock` con su grafo. Las subespecificaciones (`Firebase/Core`) se agrupan en su pod raíz y
   los pods locales o de git (`EXTERNAL SOURCES`) se omiten.
6. **Haskell (Hackage):** `*.cabal` (`build-depends`; las secciones test-suite y benchmark son de desarrollo),
   `cabal.project.freeze` o `cabal.freeze` y `stack.yaml.lock`. De este último solo salen las extra-deps: las del
   snapshot de Stackage no figuran y se avisa. Se añade el operador PVP `^>=` (`^>=1.2.3` es `>=1.2.3 && <1.3`) y
   `&&`. Las versiones marcadas como obsoletas en Hackage se informan como deprecadas.
7. **C/C++ (ConanCenter):** `conanfile.txt`, `conanfile.py` (`requires` y `self.requires`) y `conan.lock` (formatos
   de Conan 1 y 2); `tool_requires` cuenta como desarrollo. Las versiones disponibles se leen del `config.yml` de cada
   receta en conan-center-index.
8. **Bioconductor:** el mismo `renv.lock` alimenta dos ecosistemas (CRAN y Bioconductor) sin repetirse en la lista
   de manifiestos.
9. **YAML:** el lector propio acepta listas "compactas", a la misma indentación que su clave (`packages:` y debajo
   `- a`), forma que usan `Podfile.lock` y `stack.yaml.lock`.

## Consecuencias

- Sin credenciales de OSS Index, CocoaPods solo se inventaría (no se verifica); el aviso lo dice explícitamente.
- Swift, CocoaPods y Conan tienen pocos avisos publicados en todas las fuentes: un resultado limpio no garantiza que
  no haya problemas (limitación declarada en el plan).
- C/C++ solo se cubre si se gestiona con Conan; el código copiado dentro del repositorio no se detecta.
