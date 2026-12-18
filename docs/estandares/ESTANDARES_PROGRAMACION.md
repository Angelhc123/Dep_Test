# Estándares de programación — Programa principal (`packages/core`, `apps/api`, `apps/web`, `apps/cli`)

> Este documento describe las convenciones **ya aplicadas en el código real** del monorepo principal de DepScan, verificadas contra `tsconfig.base.json`, `eslint.config.js`, `.prettierrc` y el código fuente de `packages/core`, `apps/api`, `apps/web` y `apps/cli`. No cubre la extensión de VS Code (`apps/vscode`): sus estándares están en `docs/estandares/ESTANDARES_PROGRAMACION_EXTENSION.md`, porque es un paquete con tooling y convenciones de nombres distintas.

---

## 1. Alcance

Aplica a los cuatro paquetes que comparten `tsconfig.base.json` y `eslint.config.js` en la raíz del repositorio:

| Paquete | Rol | Config propia |
|---|---|---|
| `packages/core` | Motor del escáner (sin dependencias de runtime) | `packages/core/tsconfig.json` |
| `apps/api` | Servidor Fastify + SQLite | `apps/api/tsconfig.json` |
| `apps/web` | Interfaz React + Vite | `apps/web/tsconfig.json`, Tailwind |
| `apps/cli` | Línea de comandos | `apps/cli/tsconfig.json` |

---

## 2. Lenguaje y compilador

Todo el stack está en **TypeScript**, compilado con las opciones de `tsconfig.base.json` que cada paquete extiende:

```json
{
  "target": "ES2023",
  "lib": ["ES2023"],
  "module": "NodeNext",
  "moduleResolution": "NodeNext",
  "strict": true,
  "noUncheckedIndexedAccess": true,
  "noImplicitOverride": true,
  "esModuleInterop": true,
  "skipLibCheck": true,
  "forceConsistentCasingInFileNames": true,
  "declaration": true,
  "declarationMap": true,
  "sourceMap": true,
  "composite": true
}
```

Puntos que todo el código debe respetar porque el compilador los exige:

- **`strict: true`**: nada de `any` implícito, variables y parámetros deben tener tipo inferible o explícito, `null`/`undefined` se controlan explícitamente.
- **`noUncheckedIndexedAccess: true`**: acceder a un arreglo o `Record` por índice devuelve `T | undefined`, no `T`. Por eso el código usa comprobaciones (`if (x) …`) o el operador `!` solo cuando ya se verificó la existencia a mano (ver `packages/core/src/scan.ts`, línea 55: `MIGRATIONS[v]!` tras el `for` que ya garantiza el rango).
- **`noImplicitOverride: true`**: cualquier método que sobrescribe uno de una clase base debe llevar `override` explícito.
- **Módulos `NodeNext`**: las importaciones relativas usan **siempre la extensión `.js`**, aunque el archivo fuente sea `.ts` (regla de resolución de módulos ESM de Node). Ejemplo real, `packages/core/src/scan.ts`:

  ```ts
  import { buildRemediation } from "./analysis/remediation.js";
  import type { CveEnricher, VulnSource } from "./sources/ports.js";
  ```

  Nunca se omite la extensión ni se usa `.ts` en el import.

- `packages/core` compila además con `composite: true` y `declaration: true`: genera sus `.d.ts` porque `apps/api`, `apps/cli` y la extensión de VS Code lo consumen como librería (`@depscan/core`), no como código fuente copiado.

---

## 3. Formato automático (Prettier)

Configuración real, `.prettierrc` en la raíz:

```json
{
  "printWidth": 110,
  "semi": true,
  "singleQuote": false,
  "trailingComma": "all"
}
```

- Ancho de línea: **110 caracteres**.
- **Siempre punto y coma** al final de sentencia.
- **Comillas dobles**, nunca simples, en strings de TypeScript/JavaScript (las plantillas con backticks se usan para interpolación, no por preferencia de comillas).
- **Trailing comma `"all"`**: toda lista multilínea (parámetros, arrays, objetos) lleva coma final, incluido el último elemento.

Se aplica con `npm run format` (`prettier --write .`) y se verifica que el código ya esté formateado antes de cualquier commit relevante.

---

## 4. Linter (ESLint)

Configuración real, `eslint.config.js`:

- Base: `js.configs.recommended` + `tseslint.configs.recommended` (reglas recomendadas de ESLint y de `typescript-eslint`, **sin** el perfil `strict-type-checked`; es decir, se apoya en el compilador estricto de TypeScript para la seguridad de tipos, y en ESLint para el resto).
- `apps/web/**/*.{ts,tsx}` añade `eslint-plugin-react-hooks` con sus reglas recomendadas (reglas de los hooks de React: dependencias de `useEffect`, orden de llamada, etc.) — **solo** en la web; el motor, la API y la CLI no usan React y no cargan ese plugin.
- Variables globales de Node (`globals.node`) para todo el monorepo; `globals.browser` se añade únicamente a `apps/web`.
- Están explícitamente excluidos del lint: `dist/`, `coverage/`, `reports/`, `docs/RUP/`, los proyectos de laboratorio de otro curso (`si784-2026-ii-*`, `labssegundaUNidad/`), `.features-gen/`, `.stryker-tmp/` y `benchmark/results/`.

Se ejecuta con `npm run lint` (`eslint .`) y debe pasar sin errores antes de integrar cualquier cambio.

---

## 5. Nombres de archivos

| Carpeta | Convención | Ejemplos reales |
|---|---|---|
| `packages/core/src/**` (lógica, adaptadores) | **kebab-case**, un archivo por responsabilidad | `depsdev-client.ts`, `github-source.ts`, `cwe-guidance.ts`, `lockfile.ts` |
| `packages/core/test/**` | igual nombre que el módulo que prueba + `.test.ts` | `cvss.test.ts`, `files.test.ts`, `ecosistemas-fase4.test.ts` |
| `apps/web/src/pages/**` | **PascalCase.tsx**, un componente de página por archivo, nombre = nombre del componente exportado | `NewScan.tsx`, `Compare.tsx`, `History.tsx` |
| `apps/web/src/components/**` | **PascalCase.tsx** cuando el archivo exporta un único componente principal; **minúscula.tsx** cuando exporta varios componentes relacionados (un módulo de utilidades visuales) | `AlertsPanel.tsx`, `DependenciesTable.tsx` (un componente) · `charts.tsx`, `ui.tsx` (varios: `Bars`, `Donut`, `Card`, `Spinner`…) |
| `apps/web/src/lib/**` | **camelCase.ts**, sin componentes, solo lógica/cliente HTTP | `api.ts`, `auth.ts`, `format.ts`, `manifests.ts`, `router.ts` |
| `apps/api/src/**` | camelCase o nombre simple en minúscula según el módulo | `app.ts`, `db.ts`, `analytics.ts`, `telemetry.ts` |
| `apps/cli/src/**` | `index.ts` como único punto de entrada | — |

No se usan mayúsculas en nombres de archivo fuera de `apps/web` (ni en `core`, ni en `api`, ni en `cli`): esa es una convención exclusiva de React, donde el nombre del archivo debe calzar con el del componente exportado.

---

## 6. Nombres de identificadores

- **Funciones y variables**: `camelCase`. Ejemplos reales: `resolveProject`, `buildFinding`, `normalizeVulnerability`, `countUnique`.
- **Tipos, interfaces, clases y componentes React**: `PascalCase`. Ejemplos: `interface ScanReport`, `interface Finding`, `class Database`, `class ApiError extends Error`, componente `function NewScan()`.
- **Constantes exportadas de configuración/límites**: `UPPER_SNAKE_CASE`. Ejemplos reales de `packages/core/src/scan.ts`: `export const SCANNER_VERSION = "0.1.0";` y `export const MAX_HEALTH_PACKAGES = 400;`.
- **Interfaces de puerto** (arquitectura hexagonal, `sources/ports.ts`): se nombran con el sufijo que describe su rol, no su implementación — `VulnSource`, `CveEnricher`, `RegistrySource`, `KevSource`, `EpssSource`, `ExploitSource`, `LifecycleSource`, `PackageMetadataSource`, `DependencyGraphSource`.
- **Clases adaptadoras** que implementan un puerto: sufijo `Client` cuando hablan con una API externa concreta — `OsvClient`, `NvdClient`, `KevClient`, `EpssClient`, `DepsDevClient`, `EndoflifeClient`, `OssIndexClient`, `ExploitsClient`. El nombre de la clase identifica la fuente real; el puerto que implementa identifica el rol abstracto.
- Nunca se usan prefijos húngaros (`strName`, `iCount`) ni abreviaturas no estándar; si existe una abreviatura de dominio aceptada (`cve`, `cvss`, `osv`, `nvd`, `kev`, `epss`, `sbom`, `purl`, `vex`) se usa en minúscula dentro de un identificador camelCase (`cvss3BaseScore`, `purlWithoutVersion`).

---

## 7. Módulos e imports

- **ESM puro** en todo el repositorio (`"type": "module"`), nunca `require`/`module.exports`.
- **Nunca exports por defecto** en `packages/core`: todo se exporta con nombre (`export function`, `export const`, `export interface`), para que los imports sean explícitos y el árbol de dependencias quede trazable (`import { buildRemediation } from "./analysis/remediation.js"`, no `import buildRemediation from ...`).
- **`import type`** para todo lo que es solo tipo, nunca mezclado sin marcar: ver `packages/core/src/scan.ts` — `import type { CveEnricher, CveInfo, ... } from "./sources/ports.js"` separado de los imports de valores.
- Orden habitual de imports en un archivo: (1) dependencias externas de Node o de npm, (2) módulos internos del propio paquete por ruta relativa, (3) tipos (`import type`) casi siempre al final o agrupados aparte.
- El motor (`packages/core`) **no importa nada** de `apps/api`, `apps/web` ni `apps/cli`: la dependencia va siempre de las aplicaciones hacia el core, nunca al revés. Es la regla central de la arquitectura hexagonal del proyecto y el linter/compilador no la fuerza automáticamente — se respeta por disciplina de diseño, documentada en el ADR-007 (`docs/decisiones/`).

---

## 8. Comentarios y documentación en el código

- Comentario corto en **español**, estilo JSDoc de una línea (`/** ... */`), **solo sobre lo que el nombre no deja claro**: una regla de negocio, una unidad, un límite, una referencia a la documentación del proyecto. Ejemplos reales:

  ```ts
  /** Fallas únicas (por ID) que cumplen la condición. */
  function countUnique(...) { ... }

  /** Máximo de paquetes cuyo estado se revisa en el registro por escaneo (directas primero). */
  export const MAX_HEALTH_PACKAGES = 400;
  ```

- Nunca se documenta lo obvio (`/** obtiene el usuario */ function getUser()`); si hace falta explicar qué hace una función para entenderla, el nombre está mal elegido, no falta comentario.
- Cuando una decisión de diseño no es evidente leyendo el código, el comentario referencia el documento que la sustenta en vez de repetir la justificación completa inline: `// Privacidad (Ley 29733): consentimiento para analíticas y auditoría de accesos del administrador.` (en `apps/api/src/db.ts`), o referencias directas a `docs/planificacion/PLAN_AMPLIACION.md §13.6` y a los ADR correspondientes.
- No se dejan bloques de comentarios multilínea a modo de documentación extensa dentro del código fuente; la documentación extensa vive en `docs/`.

---

## 9. Manejo de errores

Dos registros distintos, según la capa:

1. **Funciones puras de análisis/parseo** (dentro de `packages/core`): ante una entrada inválida pero *esperable* (un vector CVSS mal formado, una versión no resoluble, un manifiesto sin la clave esperada), **devuelven `null` o `undefined`**, nunca lanzan. Ejemplo real, `packages/core/test/cvss.test.ts`:

   ```ts
   expect(cvss3BaseScore("CVSS:3.1/AV:N/AC:L")).toBeNull();
   ```

   El código que llama decide qué hacer con el `null` (omitir, marcar como `unknown`, etc.), sin `try/catch` de por medio.

2. **Bordes de E/S** (HTTP, base de datos, sistema de archivos): sí se usan excepciones, con una clase de error propia cuando el llamador necesita más que un mensaje. Ejemplo real, `apps/web/src/lib/api.ts`:

   ```ts
   export class ApiError extends Error {
     constructor(message: string, readonly status: number) {
       super(message);
     }
   }
   ```

   La API Fastify responde con el código HTTP correspondiente y un cuerpo `{ error: "..." }`; el cliente web reconstruye un `ApiError` con ese mismo código para que la UI pueda distinguir, por ejemplo, un 401 de un 500.

- Nunca se usa `any` para silenciar un error de tipos; si TypeScript se queja, se corrige el tipo o se usa una aserción puntual y explícita donde ya se validó el valor a mano (nunca una aserción "a ciegas").
- Las promesas que se disparan sin esperar su resultado (fire-and-forget) se marcan explícitamente con `void` para que quede claro que es intencional, no un `await` olvidado (convención visible también en la extensión, p. ej. `void vscode.window.showErrorMessage(...)`).

---

## 10. Pruebas

- Runner único para todo TypeScript del monorepo: **Vitest**. Nunca Jest ni Mocha en `core`/`api`/`web`/`cli` (Mocha solo aparece en la extensión de VS Code, para las pruebas e2e dentro del propio editor — ver el otro documento).
- Estructura: `describe("nombreDeLaFunción", () => { it("hace tal cosa", () => {...}) })`, con las descripciones de los `it` **en español** y en modo indicativo (`"rechaza vectores inválidos o de otra versión"`, no `"should reject..."`).
- Para funciones con muchos casos de entrada/salida se usa `it.each` con una tabla de tuplas, no un `it` por caso copiado y pegado. Ejemplo real, `packages/core/test/cvss.test.ts`:

  ```ts
  it.each([
    ["CVSS:3.0/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H", 9.8],
    ["CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H", 10],
  ])("%s → %d", (vector, expected) => {
    expect(cvss3BaseScore(vector)).toBe(expected);
  });
  ```

- Las pruebas de integración contra fuentes externas (OSV, NVD…) usan **respuestas grabadas** (fixtures), nunca hacen una llamada real a internet durante `npm test`.
- Comandos: `npm test` (todo), `npm run test:unit`, `npm run test:integration`, `npm run test:coverage` (meta declarada: cobertura ≥ 80 % en `packages/core`), `npm run test:mutation` (Stryker), `npm run test:ui` / `test:acceptance` (Playwright, extremo a extremo sobre la web).

---

## 11. Backend (Fastify)

- Cada ruta se tipa con los genéricos de Fastify en vez de castear el `request` a mano. Patrón real de `apps/api/src/app.ts`:

  ```ts
  app.get<{ Querystring: { range?: RangeKey } }>("/api/metrics", async (req, reply) => { ... });
  app.post<{ Body: ScanBody }>("/api/scans", async (req, reply) => { ... });
  app.get<{ Params: { id: string } }>("/api/scans/:id", async (req, reply) => { ... });
  ```

- Los códigos de salida/estado HTTP son explícitos (`reply.code(...)`), nunca implícitos.
- La validación de entrada usa JSON Schema de Fastify más guardas de tipo en el core; no se usa una librería externa de validación (`zod`, `yup`, etc.) — decisión documentada (ADR correspondiente en `docs/decisiones/`).

## 12. Frontend (React)

- Componentes funcionales con hooks, nunca componentes de clase.
- Un componente de página = un archivo en `pages/`, con el mismo nombre (PascalCase).
- Datos remotos siempre a través de **TanStack Query** (`useQuery`/`useMutation`), nunca `fetch` directo dentro de un componente — el `fetch` vive en `lib/api.ts` detrás de funciones con nombre.
- Estilos con **Tailwind CSS** utilitario; no se escriben hojas de estilo `.css` por componente salvo casos muy puntuales.
- `eslint-plugin-react-hooks` en modo recomendado es obligatorio y sin excepciones: las reglas de dependencias de `useEffect` no se silencian con comentarios `// eslint-disable`.

---

## 13. Antes de integrar un cambio

En este orden, todo debe pasar:

```bash
npm run lint        # eslint .
npm run typecheck   # tsc -b (core, api, cli) + tsc -p apps/web --noEmit
npm test            # vitest run
```

El CI (`.github/workflows/ci.yml`) ejecuta exactamente estos pasos, más el build y el propio DepScan escaneándose a sí mismo (commit `b9f210c`).
