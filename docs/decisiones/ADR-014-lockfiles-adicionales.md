# ADR-014 — Lockfiles adicionales de JavaScript y Python

- **Estado:** aceptado (Fase 3 del plan de ampliación)
- **Fecha:** 2026-12-13

## Contexto

DepScan solo leía `package-lock.json` y `requirements.txt`. Los proyectos con Yarn, pnpm, Bun, Poetry, uv,
PDM o Pipenv se analizaban sin sus transitivas (solo con los rangos del manifiesto) o no se analizaban.

## Decisión

1. **Formatos admitidos** (por orden de preferencia si conviven en una carpeta):
   - JavaScript: `npm-shrinkwrap.json` > `package-lock.json` > `pnpm-lock.yaml` > `yarn.lock` (v1 y Berry) > `bun.lock`.
   - Python: `poetry.lock` > `uv.lock` > `pdm.lock` > `Pipfile.lock`, con `pyproject.toml` (PEP 621, PEP 735,
     Poetry, PDM, uv) o `Pipfile` como manifiesto. `requirements*.txt` se sigue leyendo aparte.
2. **Sin dependencias nuevas:** lectores propios del subconjunto de TOML y YAML que usan los lockfiles
   (`parsers/formats/`). Fallan con un error claro y el escaneo cae a las dependencias declaradas con un aviso.
3. **Un único recorrido de grafo** (`parsers/graph.ts`) para todos los formatos: BFS desde las directas;
   producción gana a desarrollo; la cadena más corta da `path` y `requiredBy`. Así el resultado es idéntico
   al de `package-lock.json` para un proyecto equivalente (lo comprueban las pruebas de `lockfiles.test.ts`).
4. **Remediación según el gestor del lockfile:** `yarn add`/`yarn up -R`/`resolutions`,
   `pnpm add`/`pnpm update -r`/`pnpm.overrides`, `bun add`/`overrides`.
5. **Rangos de Poetry** (`^`, `~`) se convierten a PEP 440 para la estimación sin lockfile.

## Consecuencias

- `Pipfile.lock` no guarda el grafo: sus transitivas no tienen cadena ni `requiredBy`.
- `bun.lockb` (binario) no se lee: se avisa de usar `bun install --save-text-lockfile`.
- Los paquetes locales (workspaces, `link:`, `file:`, editables) no se consultan en OSV.
