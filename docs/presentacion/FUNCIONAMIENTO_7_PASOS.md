# Cómo funciona el código: un escaneo en 7 pasos

> Documento técnico que acompaña a la **diapositiva 14 («Un escaneo en 7 pasos»)** y a la **15 («Trazabilidad»)** de la presentación.
> Recorre el código **archivo por archivo, función por función y línea por línea**: qué variable se crea, qué contiene, quién la consume y qué pasa si algo falla.
>
> Todas las rutas están escritas **desde la raíz del repositorio** (por ejemplo `packages/core/src/scan.ts`, `apps/api/src/db.ts`). Los números de línea corresponden al commit `5085ccf`.

---

## Índice

0. [La idea general y el orquestador `scanProject()`](#0-la-idea-general-y-el-orquestador-scanproject)
1. [Paso 1 · Leer los manifiestos](#paso-1--leer-los-manifiestos)
2. [Paso 2 · Resolver la versión exacta](#paso-2--resolver-la-versión-exacta)
3. [Paso 3 · Consultar OSV en lote](#paso-3--consultar-osv-en-lote)
4. [Paso 4 · Detallar y deduplicar](#paso-4--detallar-y-deduplicar)
5. [Paso 5 · Enriquecer con NVD (opcional)](#paso-5--enriquecer-con-nvd-opcional)
6. [Paso 6 · Analizar: hallazgo, semáforo y solución](#paso-6--analizar-hallazgo-semáforo-y-solución)
7. [Paso 7 · Reportar y guardar](#paso-7--reportar-y-guardar)
8. [Ejemplo completo de principio a fin](#8-ejemplo-completo-de-principio-a-fin)
9. [Tabla resumen: variable → paso → archivo](#9-tabla-resumen-variable--paso--archivo)
10. [Preguntas probables del jurado](#10-preguntas-probables-del-jurado)

---

## 0. La idea general y el orquestador `scanProject()`

**Lo que aportan OSV y NVD:** descubrir y publicar las vulnerabilidades (son bases de datos públicas).
**Lo que aporta DepScan:** todo lo demás. Los 7 pasos los orquesta **una sola función**: `scanProject()` en `packages/core/src/scan.ts`.

```mermaid
flowchart LR
  F["files: ProjectFiles<br/>(Map ruta → texto)"] --> P1["1 · Leer<br/>packages/core/src/parsers/npm/*.ts<br/>packages/core/src/parsers/pypi/requirements.ts"]
  P1 --> P2["2 · Resolver<br/>packages/core/src/resolver/resolve.ts<br/>packages/core/src/versions/semver.ts · pep440.ts"]
  P2 --> P3["3 · Consultar<br/>packages/core/src/scan.ts L66–76<br/>packages/core/src/sources/osv/osv-client.ts · queryBatch"]
  P3 --> P4["4 · Detallar<br/>packages/core/src/sources/osv/osv-client.ts · getVulnerability<br/>packages/core/src/analysis/analyze.ts · dedupe"]
  P4 --> P5["5 · Enriquecer<br/>packages/core/src/sources/nvd/nvd-client.ts · getCve<br/>packages/core/src/analysis/analyze.ts · applyNvd"]
  P5 --> P6["6 · Analizar<br/>packages/core/src/analysis/analyze.ts<br/>packages/core/src/analysis/remediation.ts"]
  P6 --> P7["7 · Reportar<br/>packages/core/src/analysis/analyze.ts · summarize<br/>packages/core/src/report/html.ts · apps/api/src/db.ts"]
  P7 --> R["ScanReport"]
```

### 0.1 Quién llama a `scanProject()` (las tres «puertas»)

| Entrada | Archivo | Línea | Qué construye antes de llamar |
|---|---|---|---|
| API web | `apps/api/src/app.ts` | 203 (`POST /api/scans`), 254 (llamada) | `files` (desde `body.files` filtrado con `cleanPath` + `isManifestPath`, L233-237, o desde GitHub con `fetchGithub`, L225), `target`, `opts` |
| CLI | `apps/cli/src/index.ts` | 88 | `files` con `readProjectDirectory(dir)` (L82) o `fetchGithubProject` (L77); crea `OsvClient`, `NvdClient`, `RegistryClient` con una `MemoryCache` (L87-94) |
| Extensión VS Code | `apps/vscode/src/motor.ts` | 95 | lee los manifiestos del workspace |

### 0.2 Firma y parámetros (`packages/core/src/scan.ts`)

```ts
// packages/core/src/scan.ts L49-53
export async function scanProject(files: ProjectFiles, sources: ScanSources, opts: ScanOptions): Promise<ScanReport>
```

| Parámetro | Tipo (definido en) | Contenido |
|---|---|---|
| `files` | `ProjectFiles = Map<string,string>` (`packages/core/src/domain/types.ts` L12) | ruta relativa con `/` → contenido del archivo. Ej.: `"package-lock.json" → "{...}"` |
| `sources.osv` | `VulnSource` (`packages/core/src/sources/ports.ts` L46) | obligatorio. Implementado por `OsvClient` |
| `sources.nvd` | `CveEnricher` (`packages/core/src/sources/ports.ts` L62) | opcional. Implementado por `NvdClient` |
| `sources.registry` | `RegistrySource` (`packages/core/src/sources/ports.ts` L66) | opcional. Lista versiones publicadas en npm/PyPI |
| `opts.target` | `ScanTarget` (`packages/core/src/domain/types.ts` L124) | nombre y origen (`directory`/`upload`/`github`) |
| `opts.estimate` | `boolean` | estimar versiones sin lockfile con el registro |
| `opts.enrichNvd` | `boolean` | activar el paso 5 |
| `opts.includeDev` | `boolean` | incluir `devDependencies` (por defecto `true`) |
| `opts.remediation` | `boolean` | calcular soluciones (por defecto `true`) |
| `opts.onProgress` | `(stage, percent) => void` | barra de avance de la interfaz |

> **Puertos y adaptadores (arquitectura hexagonal):** `scanProject` nunca hace `fetch` directamente; solo conoce las interfaces de `packages/core/src/sources/ports.ts`. Por eso en las pruebas se le pasan fuentes simuladas.

### 0.3 Variables locales de `scanProject()` (de arriba abajo)

| Línea | Variable | Tipo | Para qué sirve |
|---|---|---|---|
| 54 | `started` | `number` | marca de tiempo para calcular `durationMs` al final (L167) |
| 55 | `progress` | función | `opts.onProgress` o una función vacía |
| 58 | `resolved` | `ResolveResult` | salida de los pasos 1 y 2 (`dependencies`, `manifests`, `warnings`) |
| 63 | `warnings` | `string[]` | copia de las advertencias; se le irán agregando más |
| 64 | `deps` | `Dependency[]` | todas las dependencias (directas y transitivas) |
| 67 | `queries` | `Map<string, PackageQuery>` | consultas únicas a OSV, clave `ecosistema\|nombre\|versión` |
| 73 | `queryList` | `PackageQuery[]` | los valores de `queries` como arreglo (orden fijo) |
| 76 | `idsPerQuery` | `string[][]` | respuesta de OSV: IDs de vulnerabilidad por consulta, **mismo orden** que `queryList` |
| 77 | `idsByKey` | `Map<string, string[]>` | índice clave → IDs, para buscar rápido por dependencia |
| 80 | `allIds` | `string[]` | todos los IDs sin repetir (para descargar cada detalle una sola vez) |
| 82 | `details` | `Map<string, OsvVulnerability>` | detalle completo de cada aviso |
| 89 | `perDep` | `Map<Dependency, DependencyVuln[]>` | vulnerabilidades ya normalizadas y deduplicadas por dependencia |
| 110 | `nvdInfo` | `Map<string, CveInfo \| null>` | (paso 5) datos de NVD por CVE |
| 111 | `failed` | `number` | (paso 5) CVE que NVD no pudo responder |
| 127 | `findings` | `Finding[]` | hallazgos ordenados por prioridad |
| 131 | `partial` | `number` | soluciones calculadas con datos incompletos |
| 150 | `unresolved` | `number` | dependencias sin versión exacta |
| 153 | `estimated` | `number` | dependencias con versión estimada |

La constante auxiliar `queryKey` (L43) arma la clave `"npm|qs|6.7.0"`. Se usa en L71, L78, L92 y L135: **es el hilo que conecta los pasos 3, 4 y 6**.

---

## Paso 1 · Leer los manifiestos

**Archivos:** `packages/core/src/parsers/npm/package-json.ts`, `packages/core/src/parsers/npm/lockfile.ts`, `packages/core/src/parsers/pypi/requirements.ts`
**Quién los llama:** `resolveNpm()` y `resolvePypi()` de `packages/core/src/resolver/resolve.ts` (paso 2). En `packages/core/src/scan.ts` ocurre dentro de la llamada de **L58** (`resolveProject`), precedida de `progress("Leyendo manifiestos", 5)` en L57.

> Los parsers **no hacen red ni tocan disco**: reciben texto y devuelven estructuras. Eso los hace puros y fáciles de probar.

### 1.1 `parsePackageJson(text)` — `packages/core/src/parsers/npm/package-json.ts` L22-49

| Línea | Qué hace | Variable |
|---|---|---|
| 24-28 | `JSON.parse(text)`; si falla, lanza `Error("package.json no es JSON válido…")` | `data: unknown` |
| 29 | valida que sea un objeto (`isRecord`, L13) | — |
| 31 | crea el mapa de dependencias declaradas por nombre | `byName: Map<string, DeclaredNpmDependency>` |
| 32-36 | define las secciones **en orden de menor a mayor prioridad**: `devDependencies`, `optionalDependencies`, `dependencies` | `sections: [clave, dev, optional][]` |
| 37-44 | recorre cada sección; como `Map.set` sobrescribe, si un paquete está en `dependencies` y en `devDependencies` **gana `dependencies`** | `range` (ej. `"^4.17.0"`) |
| 45-48 | devuelve `{ name, dependencies }` ordenado alfabéticamente | `PackageJsonInfo` |

`peerDependencies` se **omite** a propósito: no las instala este proyecto.

**`nonRegistrySpec(range)` L52-61:** detecta rangos que no apuntan al registro npm (`file:`, `workspace:`, `git+…`, `github:`, `usuario/repo`, `https:`, `npm:`). Devuelve el motivo (`"dependencia desde git"`) o `null`. Lo usa `packages/core/src/resolver/resolve.ts` para marcar la dependencia como «no verificable».

### 1.2 `parseLockfile(text)` — `packages/core/src/parsers/npm/lockfile.ts` L142-231

Entiende `package-lock.json` y `npm-shrinkwrap.json` en sus **tres versiones**:
- **v2 / v3**: mapa plano `"packages"` con rutas tipo `"node_modules/express/node_modules/qs"`.
- **v1** (npm ≤ 6): árbol anidado `"dependencies"` con `"requires"`.

**Estructuras internas:**

| Tipo | Línea | Campos clave |
|---|---|---|
| `LockedPackage` (salida) | 9-19 | `name`, `version`, `direct`, `dev`, `optional`, `path` (cadena desde la raíz), `requiredBy` (padre + rango que pide) |
| `Node` (interno) | 27-38 | `location` (ruta en `node_modules`), `name`, `version`, `dev`, `link`, `workspace`, `deps` (nombre → rango) |

**Flujo dentro de `parseLockfile`:**

| Línea | Qué hace | Variables |
|---|---|---|
| 145-149 | `JSON.parse` con error claro si falla | `data` |
| 151 | lee `lockfileVersion` (si falta, asume 1) | `lockfileVersion` |
| 153-154 | elige el lector: `fromPackagesMap()` (L86, v2/v3) o `fromV1()` (L113, v1). Ambos producen **el mismo formato** | `nodes: Map<location, Node>`, `root: Node` |
| 157-158 | mapas del recorrido | `pathOf: Map<location, string[]>`, `parentOf: Map<location, {name, range}>` |
| 160 | puntos de partida: la raíz y los *workspaces* | `starts` |
| 161-169 | las dependencias de la raíz se resuelven y entran a la cola con cadena de longitud 1 (`[nombre]`) → **directas** | `queue: Node[]` |
| 170-181 | **BFS** (recorrido en anchura): la primera vez que se llega a un nodo es por la **cadena más corta**. Guarda `pathOf` y `parentOf` | `cur`, `curPath` |
| 184 | agrupa por `nombre@versión` (un mismo paquete puede estar en varias carpetas) | `byKey: Map<string, LockedPackage>` |
| 187-188 | descarta enlaces, workspaces, versiones vacías y versiones `file:`/`git`/`https:` | — |
| 189-191 | si no tiene camino ⇒ «inalcanzable»; si la cadena mide 1 ⇒ directa | `unreachable`, `isDirect` |
| 204-214 | si ya existía: `direct ||=` (basta una ruta directa), `dev &&=` (es dev solo si **todas** las copias lo son), se queda con la cadena más corta | `prev` |
| 217-222 | advertencias: paquetes inalcanzables (lockfile desactualizado) y lockfile v1 | `warnings` |
| 224-230 | devuelve `{ lockfileVersion, packages, warnings }` ordenado | `LockfileInfo` |

**`resolveFrom(nodes, from, name)` L61-71** imita el algoritmo de Node: busca `from/node_modules/name`; si no existe, sube un nivel (`lastIndexOf("/node_modules/")`) hasta la raíz. Así se sabe **qué copia exacta** de `qs` usa `body-parser`.

### 1.3 `parseRequirements(entryFile, read)` — `packages/core/src/parsers/pypi/requirements.ts` L153-201

| Línea | Función / regla | Detalle |
|---|---|---|
| 35 | `normalizePyName` | PEP 503: `Django_REST.framework` → `django-rest-framework` |
| 39 | `GLOBAL_OPTIONS` | regex de opciones que se ignoran (`-i`, `--index-url`, `--trusted-host`…) |
| 42 | `REQ_RE` | captura `nombre`, `[extras]` y el especificador |
| 62-81 | `logicalLines(text)` | quita comentarios (`#` al inicio o tras espacio, L69) y une líneas terminadas en `\` (L70); conserva el **número de línea original** |
| 83-151 | `parseRequirementLine(line, file, lineNo)` | quita `--hash=…` (L85-88), separa el marcador `; python_version<"3.8"` (L90-94), detecta `pkg @ https://…` (L97), URLs/rutas sin nombre o `#egg=` (L115-133), y finalmente aplica `REQ_RE` (L135). El especificador queda sin espacios (L137): `">= 2.0 , <3"` → `">=2.0,<3"` |
| 157 | `visited: Set<string>` | evita **ciclos** entre archivos `-r` |
| 159 `visit(file, from)` | función recursiva | |
| 160-163 | si ya se visitó ⇒ advertencia «referencia circular» | |
| 165-168 | si el archivo no existe ⇒ advertencia | |
| 172-175 | `-r otro.txt` / `--requirement` ⇒ `visit(joinPath(dirname(file), …))` (ruta relativa al archivo actual) | |
| 177-180 | `-c` (constraints) ⇒ advertencia, no se analiza | |
| 181 | opciones globales ⇒ se ignoran | |
| 182-187 | `-e` editable ⇒ se registra con `nonRegistry: "editable (-e)"` | |
| 189-191 | otra opción `-x` desconocida ⇒ advertencia | |
| 193-195 | requisito normal ⇒ `deps.push(r)`; si devolvió texto, era un error ⇒ `warnings` | |
| 199-200 | arranca en `entryFile` y devuelve `{ dependencies, files, warnings }` | `files` = archivos leídos en orden |

**Resultado del paso 1:** listas de dependencias **declaradas** (`DeclaredNpmDependency`, `LockedPackage`, `DeclaredPyDependency`). Todavía no son el tipo final `Dependency`.

---

## Paso 2 · Resolver la versión exacta

**Archivos:** `packages/core/src/resolver/resolve.ts`, `packages/core/src/versions/index.ts`, `packages/core/src/versions/semver.ts`, `packages/core/src/versions/pep440.ts`
**En `packages/core/src/scan.ts`:** L58-64.

> **Por qué es fundamental:** `package.json` dice `"^4.17.0"` («cualquier 4.x ≥ 4.17.0»). Que sea vulnerable o no depende de **la versión concreta instalada** (4.17.1 vs 4.17.3). Esa versión la da el lockfile.

### 2.1 `resolveProject(files, opts)` — `packages/core/src/resolver/resolve.ts` L195-224

| Línea | Qué hace | Variables |
|---|---|---|
| 196 | crea el acumulador de salida | `out: ResolveResult = { dependencies: [], manifests: [], warnings: [] }` |
| 197 | lista de dependencias que quedan con rango sin fijar | `pending: Pending[]` |
| 198 | `includeDev` por defecto `true` | `includeDev` |
| 199 | rutas ordenadas (resultado determinista) | `paths` |
| 201-203 | carpetas que tienen algún archivo npm | `npmDirs: Set<string>` |
| 204-206 | carpetas que tienen lockfile | `lockDirs: Set<string>` |
| 207-213 | por cada carpeta npm: si es un *workspace* cubierto por un lockfile de una carpeta superior, se salta (L209-211); si no, `resolveNpm()` | `coveredByAncestor` |
| 215-216 | archivos `requirements*.txt` (filtro `isRequirementsFile`, `packages/core/src/project/files.ts` L34) ⇒ `resolvePypi()` | `reqFiles` |
| 218 | si hay pendientes **y** el usuario activó `estimate` **y** hay registro ⇒ `estimate()` | — |
| 220-222 | si no se usó ningún manifiesto ⇒ advertencia | — |

### 2.2 `resolveNpm(files, dir, pending, out, includeDev)` — L56-144

| Línea | Qué hace | Variables |
|---|---|---|
| 63 | ruta del `package.json` de la carpeta | `pkgPath` |
| 64-68 | prefiere `npm-shrinkwrap.json`, luego `package-lock.json` | `lockPath` |
| 70-80 | **Paso 1** → `parsePackageJson()`; guarda nombre → `{range, dev}` | `declared: Map` |
| 85 | **Paso 1** → `parseLockfile()` | `lock: LockfileInfo` |
| 87 | copia las advertencias del lockfile con prefijo de ruta | — |
| 89-104 | **convierte cada `LockedPackage` en `Dependency`**: `resolved = p.version`, `resolution = "lockfile"`, `declared` = rango del `package.json` solo si es directa | `seen: Set<string>` |
| 105-122 | dependencias de `package.json` que **no** están en el lockfile ⇒ advertencia «¿lockfile desactualizado?» y se tratan con `unresolved()` | `missing` |
| 124-126 | si el lockfile está corrupto ⇒ advertencia y se sigue solo con `package.json` | — |
| 129-143 | **sin lockfile**: advertencia y cada dependencia pasa por `unresolved()` | `base` |

### 2.3 `unresolved(base, range, reason, pending)` — L38-54

Decide qué hacer con una dependencia que solo tiene un rango:

1. Si no hay `reason` (no es git/URL/local), llama a `exactVersion(ecosistema, range)` (L44).
   - `"4.17.21"` o `"==2.31.0"` ⇒ **versión exacta** ⇒ `resolution: "exact-pin"` (L45).
2. Si no se puede fijar ⇒ `resolved: null`, `resolution: "unknown"`, `note` con el motivo (L46-51).
3. Si era un rango normal (`"^4.17.0"`), se agrega a `pending` (L52) para que `estimate()` lo intente.

### 2.4 `resolvePypi(files, reqFiles, pending, out)` — L146-172

| Línea | Qué hace |
|---|---|
| 147 | `read` = lector sobre el `Map` de archivos (no toca disco) |
| 149 | **Paso 1** → `parseRequirements()` por cada archivo |
| 150 | `included`: archivos que fueron incluidos por otro con `-r` (todos menos el primero de cada `info.files`) |
| 152 | si un archivo ya fue incluido por otro, **no se procesa como entrada propia** (evita duplicados) |
| 155-159 | `seen` con clave `nombre\|especificador` para no repetir |
| 165 | `dev` = el nombre del archivo contiene `dev` o `test` (`requirements-dev.txt`) |
| 169 | todas pasan por `unresolved()`: en Python **no hay lockfile**, solo se resuelve si es `==x.y.z` |

### 2.5 `estimate(pending, registry, warnings)` — L174-192 (opcional)

- `mapLimit(pending, 8, …)` (L175): máximo 8 consultas al registro en paralelo.
- `registry.listVersions()` (L177): todas las versiones publicadas.
- `maxSatisfying(ecosistema, versions, range)` (L182): la **más alta** que cumple el rango.
- Muta la dependencia: `dep.resolved = best`, `dep.resolution = "registry-estimate"` (L184-186).

### 2.6 La fachada de versiones — `packages/core/src/versions/index.ts`

El resto del motor nunca sabe si es npm o PyPI: llama a la fachada y esta elige el comparador.

| Función | Línea | npm (`packages/core/src/versions/semver.ts`) | PyPI (`packages/core/src/versions/pep440.ts`) |
|---|---|---|---|
| `isValidVersion` | 9 | `parseSemver` (L34) | `parsePep440` (L36) |
| `compareVersions` | 13 | `compareSemver` (L81) | `comparePep440` (L120) |
| `satisfies` | 17 | `satisfiesSemver` (L248) | `satisfiesPep440` (L199) |
| `maxSatisfying` | 21 | `maxSatisfyingSemver` (L255) | `maxSatisfyingPep440` (L207) |
| `exactVersion` | 25 | `exactSemver` (L268) | `exactPep440` (L222) |
| `majorOf` | 30 | `major` | primer número del *release* |

`packages/core/src/versions/semver.ts` implementa `^` (`caret`, L117), `~` (`tilde`, L125), `x`/`*` (`xrange`, L132) y rangos con guion (`parseHyphen`, L175). `packages/core/src/versions/pep440.ts` implementa `==`, `!=`, `>=`, `~=`, `===`, comodines `==1.*`, pre-releases (`isPrerelease`, L61) y versiones locales. Son **comparadores propios** (ver `docs/decisiones/ADR-003-comparadores-propios.md`).

**Resultado del paso 2** (vuelve a `packages/core/src/scan.ts` L63-64): `deps: Dependency[]`, cada una con `name`, `ecosystem`, `declared`, `resolved` (o `null`), `resolution`, `direct`, `dev`, `path`, `sourceFile`, `requiredBy`.

---

## Paso 3 · Consultar OSV en lote

**Archivos:** `packages/core/src/scan.ts` L66-78, `packages/core/src/sources/osv/osv-client.ts` L39-85, `packages/core/src/sources/http.ts` L32-64

### 3.1 Armar las consultas únicas — `packages/core/src/scan.ts` L66-73

```ts
const queries = new Map<string, PackageQuery>();          // L67
for (const d of deps) {                                   // L68
  if (!d.resolved) continue;                              // L69  sin versión ⇒ no se consulta
  const q = { name: d.name, ecosystem: d.ecosystem, version: d.resolved };  // L70
  queries.set(queryKey(q), q);                            // L71  misma clave ⇒ se sobrescribe ⇒ 1 sola consulta
}
const queryList = [...queries.values()];                  // L73
```

- **L69:** las dependencias con `resolved = null` se saltan; se contarán como «no verificadas» en el paso 7.
- **L71:** si `qs@6.7.0` aparece en dos manifiestos, se consulta **una sola vez**.

### 3.2 La llamada — `packages/core/src/scan.ts` L75-78

| Línea | Qué hace |
|---|---|
| 75 | `progress("Consultando OSV (N paquetes)", 20)` |
| 76 | `idsPerQuery = await sources.osv.queryBatch(queryList)` (si la lista está vacía, `[]`) |
| 77-78 | construye `idsByKey`: `queryList[i]` ↔ `idsPerQuery[i]`. Funciona porque `queryBatch` **garantiza el mismo orden** (contrato en `packages/core/src/sources/ports.ts` L47) |

### 3.3 `OsvClient.queryBatch(queries)` — `packages/core/src/sources/osv/osv-client.ts` L39-66

| Línea | Qué hace | Variables |
|---|---|---|
| 5 | límite de OSV: **1000 consultas por petición** | `OSV_BATCH_LIMIT` |
| 41-42 | parte la lista en bloques de 1000 | `start`, `chunk` |
| 43-48 | cuerpo `{ queries: [{ package: {name, ecosystem}, version }] }` | `body` |
| 49-53 | `POST https://api.osv.dev/v1/querybatch` vía `httpJson` | `res: BatchResponse` |
| 54-56 | si la respuesta no tiene el mismo número de resultados ⇒ error (protege el orden) | — |
| 57-63 | para cada resultado: toma los `id`; si viene `next_page_token`, pide el resto con `remainingIds()` (L68-85, `POST /v1/query` con `page_token`); elimina repetidos con `Set` | `ids` |
| 65 | devuelve `string[][]` | `results` |

> El *querybatch* de OSV **solo devuelve IDs** (y `modified`), no el detalle. Por eso existe el paso 4.

### 3.4 Robustez de red — `packages/core/src/sources/http.ts`

`httpJson(url, opts)` L32-64:
- **Timeout** de 20 s por defecto con `AbortSignal.timeout` (L47).
- **404 ⇒ `null`** (L49), no error.
- **Reintentos** (3 por defecto) solo en 429, 403 y 5xx (L51), respetando la cabecera `Retry-After` o con espera exponencial 1 s, 2 s, 4 s (L54-55).
- Errores de red también se reintentan (L56-61).
- Envía `User-Agent` propio (L3, L41).

---

## Paso 4 · Detallar y deduplicar

**Archivos:** `packages/core/src/scan.ts` L80-98, `packages/core/src/sources/osv/osv-client.ts` L110-115 (`getVulnerability`), `packages/core/src/analysis/analyze.ts` L35-133 (`normalizeVulnerability`, `dedupe`), `packages/core/src/analysis/affected.ts`, `packages/core/src/analysis/cvss.ts`

### 4.1 Descargar el detalle — `packages/core/src/scan.ts` L80-86

| Línea | Qué hace | Variables |
|---|---|---|
| 80 | todos los IDs sin repetir: `[...new Set(idsPerQuery.flat())]` | `allIds` |
| 81 | `progress("Descargando detalle de N vulnerabilidades", 45)` | — |
| 82 | mapa destino | `details: Map<string, OsvVulnerability>` |
| 83 | `mapLimit(allIds, 8, …)`: **8 descargas en paralelo** como máximo | — |
| 84 | `sources.osv.getVulnerability(id)` | `v` |
| 85 | se guarda **solo si existe y no está retirado** (`withdrawn`) | — |

**`getVulnerability(id)`** (`packages/core/src/sources/osv/osv-client.ts` L110-115): `GET /v1/vulns/{id}` envuelto en `cached()` con clave `osv:vuln:{id}` y TTL de **24 h** (86 400 s). `cached()` (`packages/core/src/sources/http.ts` L85-98) guarda incluso los `null` para no repetir un 404.

**`mapLimit(items, limit, fn)`** (`packages/core/src/sources/http.ts` L67-82): crea `min(limit, items.length)` *workers* que comparten el índice `next`; conserva el orden de resultados.

### 4.2 Normalizar por dependencia — `packages/core/src/scan.ts` L89-98

```ts
const perDep = new Map<Dependency, DependencyVuln[]>();      // L89
for (const d of deps) {
  if (!d.resolved) continue;
  const ids = idsByKey.get(queryKey({...})) ?? [];            // L92  IDs que OSV dio para esta dependencia
  const items = ids.flatMap((id) => {                         // L93
    const osv = details.get(id);
    return osv ? [normalizeVulnerability(osv, d)] : [];       // L95  OSV → modelo propio
  });
  if (items.length) perDep.set(d, dedupe(items, d.ecosystem)); // L97 une duplicados
}
```

Solo las dependencias **con al menos una vulnerabilidad** entran a `perDep`.

### 4.3 `normalizeVulnerability(osv, dep)` — `packages/core/src/analysis/analyze.ts` L35-76

Convierte el JSON de OSV en el tipo propio `Vulnerability` (`packages/core/src/domain/types.ts` L34-53) más sus rangos (`DependencyVuln`, L30-33).

| Línea | Qué hace | Variable resultante |
|---|---|---|
| 36 | `affectedFor()` (`packages/core/src/analysis/affected.ts` L6): se queda solo con las entradas `affected` de **este** paquete y ecosistema (normaliza nombres PyPI) | `affected: OsvAffected[]` |
| 42-43 | busca el vector `CVSS_V3` y calcula el puntaje con `cvss3BaseScore()` | `v3`, `score` |
| 44-48 | si hay puntaje ⇒ `severity = severityFromScore(score)` (`packages/core/src/domain/types.ts` L163: ≥9 crítica, ≥7 alta, ≥4 media, >0 baja), `severitySource = "osv-cvss"` | `cvss`, `cvssVector`, `severity` |
| 49-57 | si no ⇒ usa la **etiqueta** textual (`CRITICAL`, `HIGH`, `MODERATE`…, tabla `LABELS` L16-22) del aviso o de su `affected` ⇒ `severitySource = "osv-label"` | — |
| 62 | `aliases` = ID propio + alias (CVE, GHSA, PYSEC…) sin repetir | `aliases` |
| 63 | `summary`: el resumen o la primera línea del detalle (máx. 200) | — |
| 69 | `fixedIn = fixedVersions(affected, eco)` (`packages/core/src/analysis/affected.ts` L14-23): versiones `fixed` de rangos SEMVER/ECOSYSTEM (ignora GIT), ordenadas | `fixedIn` |
| 70 | hasta 15 referencias | `references` |
| 72 | CWE (`database_specific.cwe_ids`) si existen | `cwes` |

**`cvss3BaseScore(vector)`** (`packages/core/src/analysis/cvss.ts` L23-54): OSV entrega el **vector** (`CVSS:3.1/AV:N/AC:L/…`), no el número. DepScan lo calcula con la fórmula oficial de FIRST: pesos `W` (L7-12), `PR` cambia si el alcance es `C` (L14-15), `iss`, `impact`, `exploitability` (L47-49) y el redondeo especial `roundUp` (L18-21).

### 4.4 `dedupe(items, ecosystem)` — `packages/core/src/analysis/analyze.ts` L86-133

**Problema:** la misma falla se publica con varios nombres: `CVE-2022-24999` = `GHSA-hrpp-h998-j3pp`. Sin deduplicar se contaría dos veces.

**Algoritmo: Union-Find** (conjuntos disjuntos):

| Línea | Qué hace | Variables |
|---|---|---|
| 87 | cada elemento empieza siendo su propio padre | `parent: number[]` |
| 88 | `find(i)` con compresión de camino | `find` |
| 89 | qué elemento vio primero cada ID | `owner: Map<string, number>` |
| 90-96 | por cada alias: si otro elemento ya lo tenía ⇒ **se unen** (`parent[find(i)] = find(j)`). La unión es **transitiva**: si A comparte con B y B con C, los tres quedan juntos | — |
| 97-101 | agrupa por raíz | `groups: Map<number, DependencyVuln[]>` |
| 104-107 | grupo de 1 ⇒ solo se le asigna el **ID canónico** | — |
| 109-114 | grupo de varios ⇒ elige la **mejor base**: primero por fuente de severidad (`nvd 3 > osv-cvss 2 > osv-label 1 > none 0`, tabla `sourceRank`), luego por gravedad | `best` |
| 115-118 | une alias y versiones corregidas (ordenadas con `compareVersions`) | `aliases`, `fixed` |
| 119, 125 | prefiere el **resumen de GHSA** (suele ser el más legible) | `ghsa` |
| 123 | `canonicalId()` (L78-80): **CVE primero, luego GHSA, luego el primero** | `id` |
| 130 | junta los rangos `affected` de todo el grupo (se usarán en el paso 6) | `affected` |

---

## Paso 5 · Enriquecer con NVD (opcional)

**Archivos:** `packages/core/src/scan.ts` L100-124, `packages/core/src/sources/nvd/nvd-client.ts`, `packages/core/src/analysis/analyze.ts` L136-146 (`applyNvd`)
**Condición (L100):** `opts.enrichNvd && sources.nvd`. Si no se cumple, el paso se salta entero.

### 5.1 Qué CVE se consultan — `packages/core/src/scan.ts` L101-108

```ts
const cves = [...new Set(                    // sin repetir
  [...perDep.values()].flat()                // todas las vulnerabilidades ya deduplicadas
    .map((i) => i.vuln.id)                   // su ID canónico
    .filter((id) => id.startsWith("CVE-")),  // solo CVE: NVD no conoce GHSA ni PYSEC
)];
```

Gracias a `canonicalId` del paso 4, si una falla tiene CVE su `id` ya **es** el CVE.

### 5.2 Consulta controlada — `packages/core/src/scan.ts` L109-120

| Línea | Qué hace |
|---|---|
| 109 | `progress("Enriqueciendo N CVE con NVD", 65)` |
| 112 | `mapLimit(cves, 4, …)`: 4 en paralelo |
| 113-117 | `getCve(id)`; si falla, **no rompe el escaneo**: solo suma `failed++` |
| 119-120 | si hubo fallos ⇒ advertencia «NVD: no se pudieron consultar N CVE» |

### 5.3 `NvdClient.getCve(cveId)` — `packages/core/src/sources/nvd/nvd-client.ts` L45-68

| Línea | Qué hace |
|---|---|
| 41 | `RateLimiter`: **5 solicitudes / 30 s sin API key, 50 / 30 s con key** (límites oficiales de NVD) |
| 46 | valida el formato `CVE-AAAA-NNNN`; si no, `null` sin red |
| 47 | caché `nvd:cve:{id}` 24 h |
| 48 | `await this.limiter.acquire()` espera turno |
| 49-53 | `GET …/cves/2.0?cveId=…`, cabecera `apiKey` si existe, timeout 30 s |
| 58-59 | elige la métrica: **CVSS 3.1 > 3.0 > 4.0 > 2.0** |
| 60-66 | devuelve `CveInfo { id, description, cvss, cvssVector, cvssVersion }` |

**`RateLimiter.acquire()`** (`packages/core/src/sources/http.ts` L129-144): ventana deslizante; guarda las marcas de tiempo en `calls`, descarta las más viejas que `windowMs` y, si ya hay `max`, duerme hasta que se libere un hueco. Las llamadas se encadenan en `chain` para que no se adelanten.

### 5.4 `applyNvd(v, info)` — `packages/core/src/analysis/analyze.ts` L136-146 (aplicado en `packages/core/src/scan.ts` L121-123)

- Si NVD no trae puntaje ⇒ la vulnerabilidad queda **igual** (L137).
- Si lo trae ⇒ **NVD gana sobre OSV**: `cvss`, `cvssVector`, `severity = severityFromScore(info.cvss)`, `severitySource = "nvd"`, y la descripción si no había.
- `packages/core/src/scan.ts` L122 **reemplaza** `it.vuln` dentro de `perDep`, así los pasos 6 y 7 ven la severidad oficial.

---

## Paso 6 · Analizar: hallazgo, semáforo y solución

**Archivos:** `packages/core/src/scan.ts` L126-148, `packages/core/src/analysis/analyze.ts` (`buildFinding`, `minSafeVersion`, `riskOf`, `sortFindings`), `packages/core/src/analysis/remediation.ts` (`buildRemediation`), `packages/core/src/analysis/affected.ts` (`isAffected`), `packages/core/src/analysis/cwe-guidance.ts`

### 6.1 Construir y ordenar hallazgos — `packages/core/src/scan.ts` L126-127

```ts
const findings = sortFindings([...perDep.entries()].map(([d, items]) => buildFinding(d, items)));
```

Un **`Finding`** (`packages/core/src/domain/types.ts` L55-68) = una dependencia vulnerable + sus vulnerabilidades.

### 6.2 `buildFinding(dep, items)` — `packages/core/src/analysis/analyze.ts` L176-195

| Línea | Qué hace | Campo de `Finding` |
|---|---|---|
| 177-179 | ordena las vulnerabilidades por severidad y luego CVSS | `vulnerabilities` |
| 180 | la peor severidad es la de la primera | `maxSeverity` |
| 181-183 | `minSafeVersion()` | `minSafeVersion`, `unfixed` |
| 184-185, 191 | compara la versión mayor actual con la segura | `majorBump` |
| 193 | `riskOf(maxSeverity)` | `risk` |

**`riskOf(s)`** L148-152 — **el semáforo:**

| Severidad | Color |
|---|---|
| `critical`, `high` | 🔴 `red` |
| `medium`, `unknown` | 🟡 `yellow` (lo desconocido no se da por seguro) |
| `low` | 🟢 `green` |

**`minSafeVersion(current, items, eco)`** L158-174:
1. Separa las fallas **con** corrección (`fixable`) y **sin** corrección (`unfixed`, se reportan aparte).
2. Candidatas = todas las versiones `fixedIn`, **mayores que la actual**, ordenadas (L167-169).
3. Devuelve la **primera** candidata que no esté afectada por ninguna falla (`isAffected`, L171).

**`isAffected(version, entries, eco)`** — `packages/core/src/analysis/affected.ts` L30-61: implementa el algoritmo del esquema OSV. Por cada rango ordena los eventos y recorre:
- `introduced` (o `"0"`) **abre** el intervalo afectado (L49-50);
- `fixed` lo **cierra exclusivo** (L51-52): la versión `fixed` ya no está afectada;
- `last_affected` lo **cierra inclusivo** (L53-55).
También devuelve `true` si la versión aparece en la lista explícita `versions` (L34).

### 6.3 `sortFindings(findings)` — `packages/core/src/analysis/analyze.ts` L198-206

Orden de prioridad: **(1)** severidad, **(2)** directas antes que transitivas, **(3)** CVSS, **(4)** nombre alfabético.

### 6.4 Calcular la solución — `packages/core/src/scan.ts` L129-148

| Línea | Qué hace | Variables |
|---|---|---|
| 129 | solo si `opts.remediation !== false` y hay hallazgos | — |
| 132 | `mapLimit(findings, 6, …)` | `f` |
| 134-136 | recupera los avisos completos que afectan a la versión actual (vuelve a usar `idsByKey` + `details` del paso 4) | `currentVulns` |
| 137-140 | **en paralelo**: `osv.queryPackage(nombre)` = **todos** los avisos del paquete (cualquier versión) y `registry.listVersions()` = todas las versiones publicadas. Cada uno con `.catch(() => null)`: si falla, el cálculo sigue con datos parciales | `advisories`, `versions` |
| 141 | `buildRemediation({ finding, advisories, currentVulns, versions })` | `f.remediation` |
| 142, 144-147 | cuenta y advierte las soluciones **no verificadas** | `partial` |

### 6.5 `buildRemediation(input)` — `packages/core/src/analysis/remediation.ts` L71-225

**Idea clave:** una versión «segura» no basta con que corrija **las fallas actuales**; una versión nueva puede tener **fallas propias**. Por eso se evalúa contra **todos** los avisos del paquete.

| Línea | Qué hace | Variables |
|---|---|---|
| 82-84 | mapa alias → ID canónico (para mostrar los mismos IDs que el hallazgo) | `canonical`, `idOf` |
| 86 | mitigaciones: *workaround* del texto del aviso (`extractWorkaround`) + guía por tipo de CWE (`cweGuidance`, `packages/core/src/analysis/cwe-guidance.ts` L142) | `mitigations` |
| 87 | enlaces a commits/PRs con la corrección (`fixUrls`, L33-37) | `patches` |
| 100-101 | sin versión exacta ⇒ `status: "unknown"` | — |
| 104 | **verificada** solo si se obtuvieron los avisos completos **y** la lista del registro | `verified` |
| 105 | avisos a evaluar: todos los del paquete (o, si falló, solo los actuales), sin retirados | `pool` |
| 106 | rangos `affected` de cada aviso para este paquete | `entries` |
| 107 | `isSafe(v)` = ningún aviso afecta a `v` | `isSafe` |
| 109-111 | candidatas: versiones **estables** del registro (`isStable`, L27, descarta pre-releases); si no hay registro, solo las `fixedIn` | `candidates` |
| 112 | versiones seguras ordenadas | `safe` |
| 113 | seguras **más nuevas** que la actual | `newer` |
| 120-130 | tres opciones: **mínima** (`newer[0]`), **misma versión mayor** (la más nueva sin cambio de mayor) y **última**; marca `breaking` si cambia la mayor | `options` |
| 132 | **recomendada** = misma mayor (sin ruptura) **o**, si no existe, la mínima | `recommended` |
| 133 | `status`: `"upgrade"` si hay recomendada; `"no-fix"` si está verificado que ninguna sirve; `"unknown"` si faltan datos | `status` |
| 135-158 | notas: solo hay seguras anteriores, cambio de mayor, dependencia de desarrollo, fallas sin corrección, `patch-package` | `notes` |
| 164-199 | **comandos npm:** directa ⇒ `npm install [-D] pkg@ver`. Transitiva ⇒ si el rango del padre (`requiredBy.range`) ya admite una versión segura (`satisfies`, L173) ⇒ `npm update pkg` (`fixableByLockfileUpdate = true`); si no ⇒ fragmento `overrides` para `package.json` + `npm install` + actualizar la directa que la trae (`dep.path[0]`). Siempre `npm ls pkg` para verificar | `commands`, `snippet` |
| 200-208 | **comandos PyPI:** `pip install "pkg==ver"` + línea a reemplazar en el `requirements.txt` | `commands`, `snippet` |
| 211-224 | devuelve el `Remediation` (`packages/core/src/domain/types.ts` L86-111); `safeVersions` de la más nueva a la más vieja, máximo 40 (`MAX_SAFE_LISTED`, L25) | — |

---

## Paso 7 · Reportar y guardar

**Archivos:** `packages/core/src/scan.ts` L150-168, `packages/core/src/analysis/analyze.ts` L208-241 (`summarize`, `shouldFail`), `packages/core/src/report/html.ts`, `packages/core/src/report/text.ts`, `apps/api/src/db.ts`, `apps/api/src/report/pdf.ts`

### 7.1 Advertencias finales — `packages/core/src/scan.ts` L150-155

| Línea | Advertencia |
|---|---|
| 150-152 | «N dependencia(s) sin versión determinable no se pudieron verificar» (`resolved === null`) |
| 153-155 | «N versión(es) estimadas con el registro: pueden no coincidir con lo instalado» |

DepScan **nunca oculta lo que no pudo revisar**: lo declara como advertencia.

### 7.2 `summarize(dependencies, findings)` — `packages/core/src/analysis/analyze.ts` L208-231

| Línea | Qué calcula | Campo de `ScanSummary` |
|---|---|---|
| 209 | contadores por severidad en 0 | `bySeverity` |
| 210-217 | cuenta **fallas únicas**: si el mismo CVE afecta a dos paquetes, cuenta **una vez** (`seen`) | `bySeverity` |
| 218-221 | la peor severidad de todo el proyecto | `worst` |
| 223-226 | totales: dependencias, directas, transitivas, sin resolver | `dependencies`, `direct`, `transitive`, `unresolved` |
| 227 | cuántos paquetes son vulnerables | `vulnerableDependencies` |
| 229 | **semáforo del proyecto**: sin hallazgos ⇒ verde; si no, `riskOf(worst)` | `risk` |

### 7.3 El objeto final — `packages/core/src/scan.ts` L157-168

```ts
return {
  scannedAt: new Date().toISOString(),  // fecha del escaneo
  scannerVersion: SCANNER_VERSION,      // "0.1.0" (L22)
  target: opts.target,                  // qué se escaneó
  manifests: resolved.manifests,        // archivos usados (paso 2)
  summary: summarize(deps, findings),   // semáforo y conteos
  findings,                             // paso 6
  dependencies: deps,                   // todas, vulnerables o no
  warnings,                             // acumuladas en todos los pasos
  durationMs: Date.now() - started,     // L54
};
```

Tipo `ScanReport`, `packages/core/src/domain/types.ts` L131-143.

### 7.4 Qué hace cada puerta con el `ScanReport`

**API (`apps/api/src/app.ts`)**

| Línea | Qué hace |
|---|---|
| 265 | le asigna un ID: `saved = { ...report, id: randomUUID() }` |
| 266 | `db.saveScan(saved, owner, isPrivate)` |
| 268-274 | telemetría (`recordScan`: origen, riesgo, dependencias, duración) |
| 276+ | log estructurado `event: "scan"` y respuesta **201** |
| 334 | `GET /api/scans/:id/report.html` ⇒ `renderHtml(scan.report)` |
| 343 | `GET /api/scans/:id/report.pdf` ⇒ `renderPdf(scan.report)` (`apps/api/src/report/pdf.ts` L62) |

**`Database.saveScan(report, owner, isPrivate)`** — `apps/api/src/db.ts` L144-162: `INSERT INTO scans` en **SQLite nativo de Node** (`DatabaseSync`, L113) con columnas `id`, `created_at`, `target_name`, `source`, `commit_sha`, `risk`, `summary_json` (para listar rápido sin abrir el reporte), `report_json` (el `ScanReport` completo), `owner` (`user:<id>` o `anon:<sesión>`) y `private` (repos privados solo los ve su dueño). Usa consultas preparadas con `?` (sin inyección SQL). Las migraciones se aplican con `PRAGMA user_version` (L127-140).

**CLI (`apps/cli/src/index.ts`)**

| Línea | Qué hace |
|---|---|
| 106-111 | formato `json` (`JSON.stringify`), `html` (`renderHtml`) o `table` (`renderText`, `packages/core/src/report/text.ts` L25) |
| 112-121 | `--output` solo dentro de la carpeta actual (evita *path traversal*) |
| 125 | **código de salida** `shouldFail(summary, failOn) ? 1 : 0` ⇒ rompe el *pipeline* de CI |

**`shouldFail(summary, threshold)`** — `packages/core/src/analysis/analyze.ts` L236-241: con `--fail-on high` falla si hay alguna falla `critical` **o** `high`.

**`renderHtml(r)`** — `packages/core/src/report/html.ts` L135-190: HTML **autocontenido** (sin recursos externos, apto para adjuntar en CI e imprimir como PDF): semáforo (L177), tarjetas por severidad (L137-142), vulnerables/total y directas/transitivas (L179-180), advertencias (L143-145), tabla resumen (`summaryRow`, L42), detalle y solución por hallazgo (`findingDetail` L108, `remediationHtml` L54), sección de **limitaciones** (L183-187) y duración (L188). Todo el texto del usuario pasa por `esc()` (contra XSS).

**Web:** `apps/web` muestra el mismo `ScanReport` en `apps/web/src/pages/ScanResult.tsx`.

---

## 8. Ejemplo completo de principio a fin

> Ejemplo ilustrativo para seguir las variables; los IDs y versiones son representativos.

**Entrada** (`files`):

```text
package.json       → { "dependencies": { "express": "^4.17.0" } }
package-lock.json  → v3, con node_modules/express (4.17.1) y node_modules/qs (6.7.0)
```

| Paso | Variable | Valor |
|---|---|---|
| 1 | `declared` (`packages/core/src/resolver/resolve.ts` L70) | `express → { range: "^4.17.0", dev: false }` |
| 1 | `lock.packages` | `express@4.17.1` (directa, `path: ["express"]`), `qs@6.7.0` (transitiva, `path: ["express","qs"]`, `requiredBy: {name:"express", range:"6.7.0"}`) |
| 2 | `deps` (`packages/core/src/scan.ts` L64) | 2 `Dependency` con `resolution: "lockfile"` |
| 3 | `queryList` (L73) | `[{npm, express, 4.17.1}, {npm, qs, 6.7.0}]` |
| 3 | `idsPerQuery` (L76) | `[[], ["GHSA-hrpp-h998-j3pp"]]` |
| 3 | `idsByKey` (L77) | `"npm\|qs\|6.7.0" → ["GHSA-hrpp-h998-j3pp"]` |
| 4 | `allIds` (L80) | `["GHSA-hrpp-h998-j3pp"]` |
| 4 | `details` (L82) | el JSON completo del aviso (aliases `["CVE-2022-24999"]`, vector CVSS, rangos) |
| 4 | `normalizeVulnerability` | `severity: "high"`, `severitySource: "osv-cvss"`, `fixedIn: ["6.7.3", …]` |
| 4 | `dedupe` | `id` canónico ⇒ **`CVE-2022-24999`** (CVE gana sobre GHSA) |
| 5 | `cves` (L101) | `["CVE-2022-24999"]` (solo si `enrichNvd`) |
| 5 | `applyNvd` | `severitySource: "nvd"` con el CVSS oficial |
| 6 | `buildFinding` | `maxSeverity: "high"`, `risk: "red"`, `minSafeVersion: "6.7.3"`, `majorBump: false` |
| 6 | `buildRemediation` | `recommended` = la más nueva 6.x segura; `express` pide `"6.7.0"` exacto ⇒ `fixableByLockfileUpdate: false` ⇒ fragmento `{"overrides": {"qs": "…"}}` + `npm install` + `npm install express@latest` + `npm ls qs` |
| 7 | `summary` | `dependencies: 2, direct: 1, transitive: 1, vulnerableDependencies: 1, bySeverity.high: 1, risk: "red"` |
| 7 | API | `db.saveScan` ⇒ fila en `scans` ⇒ respuesta 201 con el reporte |

---

## 9. Tabla resumen: variable → paso → archivo

| Variable / dato | Nace en | Se usa en | Paso(s) |
|---|---|---|---|
| `files` | `apps/api/src/app.ts` L233 / `apps/cli/src/index.ts` L82 | `resolveProject` | 0 → 1 |
| `declared`, `lock` | `packages/core/src/resolver/resolve.ts` L70, L85 | `resolveNpm` | 1 → 2 |
| `pending` | `packages/core/src/resolver/resolve.ts` L197 | `unresolved`, `estimate` | 2 |
| `resolved` / `deps` | `packages/core/src/scan.ts` L58, L64 | todos los pasos siguientes | 2 → 7 |
| `queries` / `queryList` | `packages/core/src/scan.ts` L67, L73 | `queryBatch` | 3 |
| `idsPerQuery` | `packages/core/src/scan.ts` L76 | `idsByKey`, `allIds` | 3 → 4 |
| `idsByKey` | `packages/core/src/scan.ts` L77 | L92 (paso 4) y L135 (paso 6) | 3 → 4, 6 |
| `allIds` | `packages/core/src/scan.ts` L80 | `getVulnerability` | 4 |
| `details` | `packages/core/src/scan.ts` L82 | L94 (paso 4) y L136 (paso 6) | 4 → 6 |
| `perDep` | `packages/core/src/scan.ts` L89 | paso 5 (L103, L121) y paso 6 (L127) | 4 → 5 → 6 |
| `nvdInfo` | `packages/core/src/scan.ts` L110 | `applyNvd` L122 | 5 |
| `findings` | `packages/core/src/scan.ts` L127 | remediación L132, `summarize` L163 | 6 → 7 |
| `f.remediation` | `packages/core/src/scan.ts` L141 | reportes (`remediationHtml`) | 6 → 7 |
| `warnings` | `packages/core/src/scan.ts` L63 (+ L120, L145, L152, L155) | `ScanReport.warnings` | 1 → 7 |
| `ScanReport` | `packages/core/src/scan.ts` L158 | `db.saveScan`, `renderHtml`, `renderPdf`, `shouldFail` | 7 |

### Concurrencia y límites usados

| Dónde | Límite | Motivo |
|---|---|---|
| `estimate()` `packages/core/src/resolver/resolve.ts` L175 | 8 en paralelo | registro npm/PyPI |
| `queryBatch` `packages/core/src/sources/osv/osv-client.ts` L5 | 1000 por petición | límite de OSV |
| detalle OSV `packages/core/src/scan.ts` L83 | 8 en paralelo | no saturar OSV |
| NVD `packages/core/src/scan.ts` L112 + `RateLimiter` | 4 en paralelo, 5 o 50 / 30 s | límite oficial de NVD |
| remediación `packages/core/src/scan.ts` L132 | 6 en paralelo | OSV + registro por paquete |
| caché OSV / NVD | 24 h | reescaneos rápidos |
| `httpJson` | 3 reintentos, 20 s de timeout | fallos temporales de red |

---

## 10. Preguntas probables del jurado

**¿Dónde se evita consultar dos veces el mismo paquete?**
En `packages/core/src/scan.ts` L67-73: `queries` es un `Map` con clave `queryKey` (L43); la misma clave se sobrescribe.

**¿Cómo sabe qué vulnerabilidades corresponden a qué dependencia si la consulta es en lote?**
`queryBatch` devuelve los resultados **en el mismo orden** que las consultas (lo valida en `packages/core/src/sources/osv/osv-client.ts` L54); `packages/core/src/scan.ts` L78 los empareja por índice en `idsByKey`.

**¿Cómo evitan contar dos veces una falla con CVE y GHSA?**
`dedupe()` en `packages/core/src/analysis/analyze.ts` L86 con Union-Find sobre los alias; el ID final lo elige `canonicalId()` L78 (CVE > GHSA). Además `summarize()` cuenta IDs únicos (L210-217).

**¿Qué pasa si NVD está caído o limita?**
El paso 5 es opcional; cada error se captura (`packages/core/src/scan.ts` L115) y solo se agrega una advertencia (L120). La severidad de OSV se mantiene.

**¿Por qué la versión recomendada es confiable?**
`buildRemediation()` evalúa cada versión publicada contra **todos** los avisos del paquete (`packages/core/src/analysis/remediation.ts` L105-112), no solo contra los actuales, y marca `verified` (L104) solo si tuvo los datos completos.

**¿Qué pasa con una dependencia sin lockfile?**
Si el rango es exacto (`4.17.21`, `==2.31.0`) se usa (`exact-pin`); si no, queda `unknown` o se estima con el registro si el usuario lo pidió (`packages/core/src/resolver/resolve.ts` L38-54, L174-192). En ambos casos aparece una advertencia (`packages/core/src/scan.ts` L150-155).

**¿Dónde se decide el color del semáforo?**
Por hallazgo: `riskOf()` en `packages/core/src/analysis/analyze.ts` L148. Para todo el proyecto: `summarize()` L229.

**¿Dónde se guarda el resultado?**
`db.saveScan()` en `apps/api/src/db.ts` L144, llamado desde `apps/api/src/app.ts` L266.
