# Speech · Cómo funciona el código en 7 pasos

> Guion para explicar **qué archivo hace qué** durante un escaneo, en el orden en que ocurre.
> Acompaña a la diapositiva 14 («Un escaneo en 7 pasos») y a la 15 («Trazabilidad»). El detalle línea por línea está en [`FUNCIONAMIENTO_7_PASOS.md`](FUNCIONAMIENTO_7_PASOS.md).
>
> **Duración total:** unos 5 minutos (unos 40 s por paso).
> **Cómo leerlo:** lo que está en bloque de cita (`>`) es **lo que dices en voz alta**. Lo que está en *cursiva* entre corchetes son **indicaciones para ti** (qué señalar o qué archivo abrir). Si te preguntan algo, la sección final te da la respuesta corta.

---

## Apertura · La idea central (≈ 30 s)

*[Muestra la diapositiva 14 completa. Señala las dos cajas de abajo.]*

> Antes de entrar al código, una idea que ordena todo lo demás.
>
> **OSV y NVD** son bases de datos públicas: su trabajo es **descubrir y publicar** las vulnerabilidades. Eso no lo hacemos nosotros.
>
> **DepScan aporta todo lo demás**: leer el proyecto, saber qué versión exacta está instalada, preguntar a esas bases de datos, limpiar los resultados, priorizarlos y decir cómo corregirlos.
>
> Y todo eso lo dirige **una sola función**: `scanProject()`, en el archivo `packages/core/src/scan.ts`. Es como el director de orquesta: no toca ningún instrumento, pero llama a cada parte en el orden correcto. Vamos a seguirla paso a paso.

*[Si tienes el editor abierto, muestra `packages/core/src/scan.ts`. Se ve completo en una pantalla: son 169 líneas.]*

---

## Paso 1 · Leer (≈ 40 s)

*[Señala la caja 1: `packages/core/src/parsers/npm/*.ts` y `packages/core/src/parsers/pypi/requirements.ts`.]*

> El primer paso es **leer los manifiestos**, que son los archivos donde un proyecto declara de qué librerías depende.
>
> Para esto tenemos tres lectores, que llamamos *parsers*:
> - `packages/core/src/parsers/npm/package-json.ts` lee el **`package.json`**: lo que el programador pidió, por ejemplo «express, versión 4 o superior».
> - `packages/core/src/parsers/npm/lockfile.ts` lee el **`package-lock.json`**: lo que realmente quedó instalado, incluidas las dependencias de las dependencias. Entiende las tres versiones de este formato que ha tenido npm.
> - `packages/core/src/parsers/pypi/requirements.ts` lee el **`requirements.txt`** de Python, con sus detalles: comentarios, archivos que incluyen otros archivos con `-r`, extras y condiciones según la versión de Python.
>
> Un detalle de diseño importante: estos lectores **no se conectan a internet ni leen el disco**. Reciben texto y devuelven datos. Por eso son fáciles de probar.

---

## Paso 2 · Resolver (≈ 50 s)

*[Señala la caja 2: `packages/core/src/resolver/resolve.ts` y `packages/core/src/versions/`.]*

> El segundo paso es el más importante para que el resultado sea confiable: **resolver la versión exacta**.
>
> ¿Por qué? Porque el `package.json` dice algo como «cualquier versión 4 de express». Pero que haya una vulnerabilidad o no depende de **la versión concreta instalada**: la 4.17.1 puede ser vulnerable y la 4.17.3 no. Si adivináramos, daríamos falsas alarmas o, peor, falsa tranquilidad.
>
> Esto lo hace `packages/core/src/resolver/resolve.ts`, con su función `resolveProject()`:
> - Recorre cada carpeta del proyecto y **cruza** lo declarado en el `package.json` con lo instalado según el lockfile.
> - Marca cuáles dependencias son **directas** (las que pidió el programador) y cuáles son **transitivas** (las que llegaron por otras), y guarda el camino, por ejemplo «express → body-parser → qs».
> - Si no hay lockfile, solo acepta versiones fijadas con exactitud. Lo demás lo marca como **«no verificable»**, y no lo esconde.
>
> Para comparar versiones usamos `packages/core/src/versions/semver.ts` para npm y `packages/core/src/versions/pep440.ts` para Python. Son **comparadores propios**, porque cada ecosistema tiene sus propias reglas: el `^` y el `~` de npm, o el `~=` y los comodines de Python.

---

## Paso 3 · Consultar (≈ 40 s)

*[Señala la caja 3: `packages/core/src/scan.ts` L66–76 y `packages/core/src/sources/osv/osv-client.ts`.]*

> Ya sabemos qué está instalado. Ahora toca **preguntarle a OSV** si alguna de esas versiones tiene vulnerabilidades.
>
> Primero, en `packages/core/src/scan.ts`, entre las líneas 66 y 76, armamos **una sola consulta por cada paquete y versión**. Si `qs` versión 6.7.0 aparece en dos lugares del proyecto, se pregunta **una sola vez**.
>
> Luego, `packages/core/src/sources/osv/osv-client.ts`, con su función `queryBatch()`, manda todo en **lotes de hasta mil paquetes por petición**. Así, un proyecto con ochocientas dependencias se consulta con una sola llamada y no con ochocientas.
>
> Y si la red falla, `packages/core/src/sources/http.ts` **reintenta** con esperas cada vez más largas y respeta los límites que pone el servidor.

---

## Paso 4 · Detallar (≈ 45 s)

*[Señala la caja 4: `getVulnerability` y `packages/core/src/analysis/analyze.ts` · `dedupe`.]*

> OSV, en esa primera respuesta, solo nos devuelve **los códigos** de las vulnerabilidades. Para saber qué tan graves son y en qué versión se corrigieron, pedimos **el detalle de cada una**.
>
> Eso lo hace `getVulnerability()`, en el mismo `packages/core/src/sources/osv/osv-client.ts`: **ocho descargas a la vez** y con **caché de 24 horas**, así que un segundo escaneo es mucho más rápido.
>
> Después viene algo que es aporte propio, en `packages/core/src/analysis/analyze.ts`:
> - `normalizeVulnerability()` traduce el formato de OSV a nuestro propio formato y **calcula la severidad**. OSV entrega una fórmula CVSS y no el número, así que el número lo calculamos nosotros en `packages/core/src/analysis/cvss.ts`.
> - `dedupe()` resuelve un problema real: **la misma falla se publica con varios nombres**: un CVE, un GHSA de GitHub o un PYSEC de Python. Sin esto, contaríamos la misma falla dos o tres veces. `dedupe()` las une en una sola y la muestra con su código CVE, que es el más conocido.

---

## Paso 5 · Enriquecer (≈ 30 s)

*[Señala la caja 5: `packages/core/src/sources/nvd/nvd-client.ts` y `applyNvd`.]*

> El quinto paso es **opcional**: enriquecer con **NVD**, la base oficial del gobierno de Estados Unidos.
>
> `packages/core/src/sources/nvd/nvd-client.ts` consulta **solo los códigos CVE**, porque NVD no conoce los otros, y trae el **puntaje oficial de gravedad**. Respeta el límite de NVD: cinco consultas cada treinta segundos sin clave, o cincuenta con clave.
>
> Luego `applyNvd()`, en `packages/core/src/analysis/analyze.ts`, pone ese puntaje oficial **por encima** del de OSV.
>
> Y si NVD está caído, **el escaneo no se rompe**: se queda con el dato de OSV y avisa con una advertencia.

---

## Paso 6 · Analizar (≈ 50 s)

*[Señala la caja 6: `packages/core/src/analysis/analyze.ts` y `packages/core/src/analysis/remediation.ts`.]*

> Con los datos limpios, el sexto paso es **convertirlos en decisiones**.
>
> En `packages/core/src/analysis/analyze.ts`:
> - `buildFinding()` arma un **hallazgo** por cada paquete vulnerable y le asigna su **semáforo** con `riskOf()`: **rojo** si es crítica o alta, **amarillo** si es media o desconocida, y **verde** si es baja. Lo desconocido va en amarillo a propósito: no damos por seguro lo que no sabemos.
> - `sortFindings()` los **ordena por prioridad**: primero la severidad, luego las directas antes que las transitivas y después el puntaje.
>
> Y en `packages/core/src/analysis/remediation.ts`, `buildRemediation()` calcula **la solución**. Este es nuestro principal diferenciador: no basta con una versión que corrija la falla actual, porque una versión más nueva puede tener **fallas propias**. Por eso revisamos **cada versión publicada contra todos los avisos del paquete**, con `isAffected()` de `packages/core/src/analysis/affected.ts`, y recomendamos la más cercana que quede **realmente limpia**. Además, entrega los **comandos listos** para copiar: `npm install`, `npm update`, el bloque `overrides` o `pip install`.

---

## Paso 7 · Reportar (≈ 40 s)

*[Señala la caja 7: `summarize`, `packages/core/src/report/html.ts` y `apps/api/src/db.ts`.]*

> El último paso es **entregar el resultado**.
>
> De vuelta en `packages/core/src/scan.ts`, al final, se juntan las **advertencias**: cuántas dependencias no se pudieron verificar y cuántas versiones fueron estimadas. Somos transparentes con lo que no pudimos revisar.
>
> `summarize()`, en `packages/core/src/analysis/analyze.ts`, calcula el **semáforo de todo el proyecto** y los totales, contando cada falla **una sola vez** aunque afecte a varios paquetes.
>
> Con eso se arma el objeto final, el `ScanReport`, y cada entrada hace lo suyo:
> - La **API** lo guarda en SQLite con `saveScan()`, en `apps/api/src/db.ts`.
> - La **web** lo muestra en `apps/web/src/pages/ScanResult.tsx`.
> - Los **reportes descargables** salen de `packages/core/src/report/html.ts` (HTML) y de `apps/api/src/report/pdf.ts` (PDF).
> - Y en la **CLI**, `shouldFail()` devuelve un código de error si hay fallas graves, para **detener un pipeline de integración continua** antes de publicar código vulnerable.

---

## Cierre (≈ 20 s)

*[Vuelve a la diapositiva 14 completa.]*

> En resumen: **leer, resolver, consultar, detallar, enriquecer, analizar y reportar**. Siete pasos, cada uno en su propio archivo, y todos orquestados por `scanProject()` en `packages/core/src/scan.ts`.
>
> OSV y NVD nos dan los datos; **la precisión, la limpieza de duplicados, la priorización y la solución verificada son trabajo de DepScan**.
>
> En la siguiente diapositiva mostramos exactamente en qué línea ocurre cada uno.

---

## Frase corta para recordar cada paso

| Paso | Archivo principal | Frase para recordar |
|---|---|---|
| 1 · Leer | `packages/core/src/parsers/` | «Entiendo qué pidió el proyecto.» |
| 2 · Resolver | `packages/core/src/resolver/resolve.ts` | «Sé exactamente qué versión está instalada.» |
| 3 · Consultar | `packages/core/src/sources/osv/osv-client.ts` | «Pregunto una vez por paquete y en lote.» |
| 4 · Detallar | `packages/core/src/analysis/analyze.ts` (`dedupe`) | «La misma falla con tres nombres cuenta una vez.» |
| 5 · Enriquecer | `packages/core/src/sources/nvd/nvd-client.ts` | «Puntaje oficial, sin romper si NVD falla.» |
| 6 · Analizar | `packages/core/src/analysis/remediation.ts` | «Versión segura verificada contra todos los avisos.» |
| 7 · Reportar | `apps/api/src/db.ts` · `packages/core/src/report/html.ts` | «Semáforo, guardado y reporte, sin esconder lo no verificado.» |

---

## Si te preguntan…

**«¿Dónde empieza todo?»**
> En `scanProject()`, en `packages/core/src/scan.ts`. La llaman la API desde `apps/api/src/app.ts`, la CLI desde `apps/cli/src/index.ts` y la extensión de VS Code desde `apps/vscode/src/motor.ts`. Las tres usan el mismo motor.

**«¿Por qué no basta con el `package.json`?»**
> Porque declara rangos, no versiones. La vulnerabilidad depende de la versión exacta, y esa está en el lockfile. Eso lo resuelve `packages/core/src/resolver/resolve.ts`.

**«¿Cómo evitan contar dos veces la misma falla?»**
> Con `dedupe()` en `packages/core/src/analysis/analyze.ts`: une los avisos que comparten algún código (CVE, GHSA o PYSEC) y se queda con el CVE como nombre principal.

**«¿Qué pasa si OSV o NVD fallan?»**
> `packages/core/src/sources/http.ts` reintenta. Si NVD sigue fallando, el escaneo continúa con los datos de OSV y lo avisa en las advertencias.

**«¿Por qué confiar en la versión recomendada?»**
> Porque `buildRemediation()`, en `packages/core/src/analysis/remediation.ts`, prueba cada versión publicada contra **todos** los avisos del paquete, no solo contra el actual, y marca la solución como «verificada» solo si tuvo los datos completos.

**«¿Dónde se guarda el resultado?»**
> En SQLite, con `saveScan()` de `apps/api/src/db.ts`, que se llama desde `apps/api/src/app.ts`, línea 266.
