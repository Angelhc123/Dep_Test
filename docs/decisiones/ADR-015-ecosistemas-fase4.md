# ADR-015 — Flutter/Dart, Go, Rust, PHP, Ruby, Elixir, R y Julia

- **Estado:** aceptado (Fase 4 del plan de ampliación)
- **Fecha:** 2026-12-13

## Contexto

OSV publica avisos para estos ecosistemas (se comprobó con consultas reales: `Pub`, `Go`, `crates.io`,
`Packagist`, `RubyGems`, `Hex`, `CRAN` y `Julia`), pero DepScan solo leía npm y PyPI.

## Decisión

1. **Un plugin por ecosistema** (`ecosystems/langs.ts`) sobre la interfaz existente (ADR de la Fase 0). Ningún
   cambio en el pipeline de escaneo, la deduplicación ni la priorización.
2. **Un resolutor común por carpeta** (`ecosystems/common.ts`): manifiesto → lockfile → grafo; sin lockfile, las
   versiones exactas se usan tal cual y el resto queda pendiente de estimar con el registro.

   | Ecosistema   | Manifiesto            | Lockfile                     | Grafo de transitivas                 |
   | ------------ | --------------------- | ---------------------------- | ------------------------------------ |
   | Flutter/Dart | `pubspec.yaml`        | `pubspec.lock`               | no (sí directa/dev/transitiva)       |
   | Go           | —                     | `go.mod` (MVS, con indirect) | no                                   |
   | Rust         | `Cargo.toml`          | `Cargo.lock`                 | sí                                   |
   | PHP          | `composer.json`       | `composer.lock`              | sí (`require`)                       |
   | Ruby         | `Gemfile` / `gems.rb` | `Gemfile.lock`               | sí; grupos dev/test desde el Gemfile |
   | Elixir       | `mix.exs`             | `mix.lock`                   | sí                                   |
   | R            | `DESCRIPTION`         | `renv.lock`                  | sí (`Requirements`)                  |
   | Julia        | `Project.toml`        | `Manifest.toml` (v1 y v2)    | sí                                   |

3. **Versiones por dialecto** (`versions/dialects.ts`): comparador semver tolerante (Go, Rust, Pub, Hex, Julia)
   o genérico por segmentos (RubyGems, Composer, CRAN), y un evaluador de rangos con las reglas de cada gestor:
   versión sola exacta o como `^` (Cargo, Julia), `~` de npm o pesimista (Composer), `~>` (Ruby, Hex), comodines,
   guiones, `||`/`|`/`or` y la coma como unión en Julia.
4. **Registros** para estimar, recomendar versiones y alertas de salud: pub.dev (retractadas, discontinuado),
   proxy.golang.org, crates.io (yanked), Packagist (abandonado), rubygems.org, hex.pm (retiradas), crandb
   (archivado) y el registro General de Julia (yanked).
5. **Comandos de solución nativos:** `dart pub add`/`dependency_overrides`, `go get` + `go mod tidy`,
   `cargo add`/`cargo update --precise`, `composer require`/`update --with-dependencies`, `bundle update
--conservative`, `mix deps.update`/`override: true`, `renv::install` + `snapshot` y `Pkg.add`.
6. Se ignoran las carpetas con copias de dependencias: `vendor`, `target`, `deps`, `_build`, `.dart_tool`,
   `renv`, `.bundle`, `.cargo`.

## Consecuencias

- Go: la biblioteca estándar (`stdlib`) no se analiza porque la directiva `go` es la versión mínima, no la
  usada para compilar.
- R: los paquetes de Bioconductor, GitHub o locales se omiten con un aviso.
- Pub y Go no guardan el grafo: sus transitivas no tienen cadena ni `requiredBy`.
