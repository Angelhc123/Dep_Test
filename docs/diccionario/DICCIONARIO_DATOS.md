# Diccionario de datos – DepScan

> Archivo generado automáticamente por `scripts/diccionario-datos.js` (workflow *Diccionario de datos*). No editar a mano:
> las descripciones se mantienen en el script y la estructura se lee del esquema real de SQLite.

- **Motor:** SQLite (módulo nativo `node:sqlite`), archivo `$DATA_DIR/depscan.db`
- **Versión del esquema (PRAGMA user_version):** 5
- **Tablas:** 17

## Resumen

| Tabla | Descripción | Columnas |
|---|---|---|
| [scans](#scans) | Historial de escaneos. Guarda el resumen para el listado y el reporte completo en JSON. | 10 |
| [cache](#cache) | Caché persistente de las respuestas de las fuentes externas (OSV, NVD, registros, deps.dev, KEV, EPSS, endoflife.date…). | 3 |
| [users](#users) | Cuentas de usuario creadas al iniciar sesión con Google o GitHub. | 5 |
| [identities](#identities) | Proveedores de identidad vinculados a cada usuario (una cuenta puede tener Google y GitHub). | 8 |
| [sessions](#sessions) | Sesiones de navegador (anónimas o de usuario), referenciadas por la cookie de sesión. | 5 |
| [consents](#consents) | Consentimientos del titular (Ley 29733), por tipo y versión de la política de privacidad. | 5 |
| [admin_audit](#admin_audit) | Auditoría: cada consulta del administrador a la telemetría (se conserva 1 año). | 4 |
| [metrics_minute](#metrics_minute) | Telemetría HTTP y de proceso agregada por minuto (se conserva 7 días y se compacta en horas). | 14 |
| [metrics_hour](#metrics_hour) | Telemetría agregada por hora (se conserva 90 días y se compacta en días). | 14 |
| [metrics_day](#metrics_day) | Telemetría agregada por día (se conserva 2 años). | 14 |
| [source_calls](#source_calls) | Llamadas a cada fuente externa (OSV, NVD, registros…) agregadas por minuto. | 9 |
| [scan_events](#scan_events) | Un registro por escaneo, sin el nombre del proyecto: duración, etapas, ecosistemas y resultado (1 año). | 21 |
| [finding_stats](#finding_stats) | Hallazgos agregados por día y proyecto seudónimo; alimenta los rankings con umbral k = 5 (1 año). | 12 |
| [alert_stats](#alert_stats) | Alertas de salud agregadas por día y tipo (deprecados, sin soporte, malware…). | 4 |
| [feature_events](#feature_events) | Uso de funciones con seudónimo; solo con consentimiento de estadísticas (90 días). | 4 |
| [db_stats_daily](#db_stats_daily) | Foto diaria del número de filas de cada tabla (crecimiento de la base de datos). | 4 |
| [extension_events](#extension_events) | Conteos diarios anónimos de la extensión de VS Code (escaneos y correcciones); sin usuario, IP ni proyecto (1 año). | 3 |

## scans

Historial de escaneos. Guarda el resumen para el listado y el reporte completo en JSON.

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| id | TEXT | No |  | PK | Identificador del escaneo (UUID). |
| created_at | TEXT | No |  |  | Fecha y hora del escaneo (ISO 8601, UTC). |
| target_name | TEXT | No |  |  | Nombre del proyecto escaneado (repositorio o archivo de manifiesto). |
| source | TEXT | No |  |  | Origen del escaneo: github, upload o directory. |
| commit_sha | TEXT | Sí |  |  | Commit analizado cuando el origen es un repositorio. |
| risk | TEXT | No |  |  | Semáforo de riesgo global: red, yellow o green. |
| summary_json | TEXT | No |  |  | Resumen del escaneo (conteos por severidad y riesgo) en JSON. |
| report_json | TEXT | No |  |  | Reporte completo (dependencias, vulnerabilidades y remediaciones) en JSON. |
| owner | TEXT | Sí |  |  | Dueño del escaneo: "user:<id>" o "anon:<sesión>". |
| private | INTEGER | No | 0 |  | 1 si proviene de un repositorio privado (solo lo ve su dueño); 0 si no. |

**Índices**

| Índice | Columnas | Único |
|---|---|---|
| scans_created | created_at | No |
| scans_owner | owner, created_at DESC | No |
| scans_created_at | created_at DESC | No |

## cache

Caché persistente de las respuestas de las fuentes externas (OSV, NVD, registros, deps.dev, KEV, EPSS, endoflife.date…).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| key | TEXT | No |  | PK | Clave de la entrada (fuente y consulta). |
| value | TEXT | No |  |  | Respuesta almacenada. |
| expires_at | INTEGER | No |  |  | Expiración en milisegundos desde época Unix. |

## users

Cuentas de usuario creadas al iniciar sesión con Google o GitHub.

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| id | TEXT | No |  | PK | Identificador del usuario (UUID). |
| email | TEXT | Sí |  |  | Correo electrónico informado por el proveedor. |
| name | TEXT | Sí |  |  | Nombre visible. |
| avatar_url | TEXT | Sí |  |  | URL de la foto de perfil. |
| created_at | TEXT | No |  |  | Fecha de registro (ISO 8601, UTC). |

## identities

Proveedores de identidad vinculados a cada usuario (una cuenta puede tener Google y GitHub).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| provider | TEXT | No |  | PK | Proveedor de identidad: google o github. |
| provider_user_id | TEXT | No |  | PK | Identificador del usuario dentro del proveedor. |
| user_id | TEXT | No |  | FK → users(id) ON DELETE CASCADE | Usuario de DepScan al que pertenece la identidad. |
| login | TEXT | Sí |  |  | Nombre de usuario en el proveedor (p. ej., login de GitHub). |
| email | TEXT | Sí |  |  | Correo informado por el proveedor. |
| access_token_enc | TEXT | Sí |  |  | Token de acceso cifrado con AES-256-GCM (solo GitHub, para leer repositorios). |
| scopes | TEXT | Sí |  |  | Permisos OAuth concedidos. |
| updated_at | TEXT | No |  |  | Última actualización (ISO 8601, UTC). |

**Índices**

| Índice | Columnas | Único |
|---|---|---|
| identities_user | user_id | No |

## sessions

Sesiones de navegador (anónimas o de usuario), referenciadas por la cookie de sesión.

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| id | TEXT | No |  | PK | Identificador aleatorio de la sesión (valor de la cookie). |
| user_id | TEXT | Sí |  | FK → users(id) ON DELETE CASCADE | Usuario autenticado; NULL si la sesión es anónima. |
| created_at | INTEGER | No |  |  | Creación en milisegundos desde época Unix. |
| expires_at | INTEGER | No |  |  | Expiración en milisegundos desde época Unix. |
| data | TEXT | No | '{}' |  | Datos auxiliares de la sesión en JSON (p. ej., estado OAuth). |

## consents

Consentimientos del titular (Ley 29733), por tipo y versión de la política de privacidad.

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| user_id | TEXT | No |  | PK, FK → users(id) ON DELETE CASCADE | Usuario titular del consentimiento (se borra con la cuenta). |
| kind | TEXT | No |  | PK | Tipo de consentimiento: analytics (estadísticas de uso). |
| granted | INTEGER | No |  |  | 1 si lo otorgó; 0 si lo rechazó o retiró. |
| policy_version | TEXT | No |  |  | Versión de la política de privacidad aceptada; si cambia, se vuelve a preguntar. |
| updated_at | TEXT | No |  |  | Fecha de la última respuesta (ISO 8601, UTC). |

## admin_audit

Auditoría: cada consulta del administrador a la telemetría (se conserva 1 año).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| at | TEXT | No |  |  | Fecha y hora del acceso (ISO 8601, UTC). |
| admin_user_id | TEXT | No |  |  | Administrador que consultó. |
| action | TEXT | No |  |  | Acción realizada (p. ej., metrics). |
| target | TEXT | Sí |  |  | Recurso consultado (ruta). |

**Índices**

| Índice | Columnas | Único |
|---|---|---|
| admin_audit_at | at | No |

## metrics_minute

Telemetría HTTP y de proceso agregada por minuto (se conserva 7 días y se compacta en horas).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| t | INTEGER | No |  | PK | Inicio del minuto (ms desde 1970, UTC). |
| requests | INTEGER | No |  |  | Peticiones HTTP atendidas. |
| errors_4xx | INTEGER | No |  |  | Respuestas 4xx (errores del cliente). |
| errors_5xx | INTEGER | No |  |  | Respuestas 5xx (errores del servidor). |
| p50 | REAL | No |  |  | Latencia mediana (ms). |
| p95 | REAL | No |  |  | Latencia percentil 95 (ms). |
| p99 | REAL | No |  |  | Latencia percentil 99 (ms). |
| scans | INTEGER | No |  |  | Escaneos completados. |
| cache_hits | INTEGER | No |  |  | Aciertos de caché. |
| cache_misses | INTEGER | No |  |  | Fallos de caché. |
| rss_mb | REAL | Sí |  |  | Memoria residente del proceso (MB). |
| cpu_pct | REAL | Sí |  |  | Uso de CPU del proceso (%). |
| by_route_json | TEXT | No | '{}' |  | Peticiones por ruta (método y patrón, nunca la URL concreta) en JSON. |
| by_status_json | TEXT | No | '{}' |  | Peticiones por clase de código HTTP (2xx, 4xx, 5xx, 429) en JSON. |

## metrics_hour

Telemetría agregada por hora (se conserva 90 días y se compacta en días).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| t | INTEGER | No |  | PK | Inicio de la hora (ms desde 1970, UTC). |
| requests | INTEGER | No |  |  | Peticiones HTTP atendidas. |
| errors_4xx | INTEGER | No |  |  | Respuestas 4xx (errores del cliente). |
| errors_5xx | INTEGER | No |  |  | Respuestas 5xx (errores del servidor). |
| p50 | REAL | No |  |  | Latencia mediana (ms), ponderada por peticiones. |
| p95 | REAL | No |  |  | Latencia percentil 95 (ms), ponderada por peticiones. |
| p99 | REAL | No |  |  | Latencia percentil 99 (ms): el peor valor del periodo. |
| scans | INTEGER | No |  |  | Escaneos completados. |
| cache_hits | INTEGER | No |  |  | Aciertos de caché. |
| cache_misses | INTEGER | No |  |  | Fallos de caché. |
| rss_mb | REAL | Sí |  |  | Memoria residente media del proceso (MB). |
| cpu_pct | REAL | Sí |  |  | Uso medio de CPU del proceso (%). |
| by_route_json | TEXT | No | '{}' |  | Peticiones por ruta (método y patrón, nunca la URL concreta) en JSON. |
| by_status_json | TEXT | No | '{}' |  | Peticiones por clase de código HTTP (2xx, 4xx, 5xx, 429) en JSON. |

## metrics_day

Telemetría agregada por día (se conserva 2 años).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| t | INTEGER | No |  | PK | Inicio de la día (ms desde 1970, UTC). |
| requests | INTEGER | No |  |  | Peticiones HTTP atendidas. |
| errors_4xx | INTEGER | No |  |  | Respuestas 4xx (errores del cliente). |
| errors_5xx | INTEGER | No |  |  | Respuestas 5xx (errores del servidor). |
| p50 | REAL | No |  |  | Latencia mediana (ms), ponderada por peticiones. |
| p95 | REAL | No |  |  | Latencia percentil 95 (ms), ponderada por peticiones. |
| p99 | REAL | No |  |  | Latencia percentil 99 (ms): el peor valor del periodo. |
| scans | INTEGER | No |  |  | Escaneos completados. |
| cache_hits | INTEGER | No |  |  | Aciertos de caché. |
| cache_misses | INTEGER | No |  |  | Fallos de caché. |
| rss_mb | REAL | Sí |  |  | Memoria residente media del proceso (MB). |
| cpu_pct | REAL | Sí |  |  | Uso medio de CPU del proceso (%). |
| by_route_json | TEXT | No | '{}' |  | Peticiones por ruta (método y patrón, nunca la URL concreta) en JSON. |
| by_status_json | TEXT | No | '{}' |  | Peticiones por clase de código HTTP (2xx, 4xx, 5xx, 429) en JSON. |

## source_calls

Llamadas a cada fuente externa (OSV, NVD, registros…) agregadas por minuto.

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| t | INTEGER | No |  | PK | Inicio del minuto (ms, UTC). |
| source | TEXT | No |  | PK | Fuente externa: osv, nvd o registry. |
| calls | INTEGER | No |  |  | Llamadas realizadas. |
| errors | INTEGER | No |  |  | Llamadas fallidas. |
| rate_limited | INTEGER | No |  |  | Respuestas 429 (límite de uso de la fuente). |
| total_ms | REAL | No |  |  | Suma de latencias (ms) para calcular la media. |
| max_ms | REAL | No |  |  | Latencia máxima (ms). |
| cache_hits | INTEGER | No |  |  | Aciertos de caché de esa fuente. |
| cache_misses | INTEGER | No |  |  | Fallos de caché de esa fuente. |

## scan_events

Un registro por escaneo, sin el nombre del proyecto: duración, etapas, ecosistemas y resultado (1 año).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| id | TEXT | No |  | PK | Identificador del escaneo. |
| at | INTEGER | No |  |  | Fecha y hora (ms, UTC). |
| client | TEXT | No |  |  | Cliente que lo pidió: web, api, cli o vscode. |
| source | TEXT | No |  |  | Origen: upload o github. |
| failed | INTEGER | No | 0 |  | 1 si el escaneo falló. |
| ecosystems_json | TEXT | No | '{}' |  | Dependencias por ecosistema en JSON. |
| deps_total | INTEGER | No | 0 |  | Dependencias analizadas. |
| deps_direct | INTEGER | No | 0 |  | Dependencias directas. |
| deps_vulnerable | INTEGER | No | 0 |  | Dependencias con vulnerabilidades. |
| duration_ms | REAL | No | 0 |  | Duración total (ms). |
| stages_json | TEXT | No | '{}' |  | Duración de cada etapa del motor (ms) en JSON. |
| risk | TEXT | Sí |  |  | Semáforo del resultado: red, yellow o green. |
| by_severity_json | TEXT | No | '{}' |  | Hallazgos por severidad en JSON. |
| fix_json | TEXT | No | '{}' |  | Hallazgos con versión segura, sin corrección o desconocidos, en JSON. |
| major_bumps | INTEGER | No | 0 |  | Hallazgos cuya corrección cambia la versión mayor. |
| minor_bumps | INTEGER | No | 0 |  | Hallazgos corregibles sin cambiar la versión mayor. |
| kev | INTEGER | No | 0 |  | Vulnerabilidades explotadas activamente (CISA KEV). |
| malware | INTEGER | No | 0 |  | Paquetes maliciosos detectados. |
| exploits | INTEGER | No | 0 |  | Vulnerabilidades con exploit público. |
| alerts | INTEGER | No | 0 |  | Alertas de salud. |
| target_hash | TEXT | Sí |  |  | Seudónimo HMAC del par dueño-proyecto (no permite recuperar el nombre). |

**Índices**

| Índice | Columnas | Único |
|---|---|---|
| scan_events_target | target_hash, at | No |
| scan_events_at | at | No |

## finding_stats

Hallazgos agregados por día y proyecto seudónimo; alimenta los rankings con umbral k = 5 (1 año).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| day | TEXT | No |  | PK | Día (AAAA-MM-DD, UTC). |
| target_hash | TEXT | No |  | PK | Seudónimo HMAC del proyecto. |
| ecosystem | TEXT | No |  | PK | Ecosistema del paquete. |
| package | TEXT | No |  | PK | Nombre del paquete vulnerable (dato público del registro). |
| vuln_id | TEXT | No |  | PK | Identificador de la vulnerabilidad (CVE, GHSA…). |
| severity | TEXT | No |  |  | Severidad. |
| cvss | REAL | Sí |  |  | Puntuación CVSS. |
| epss | REAL | Sí |  |  | Probabilidad de explotación EPSS (0–1). |
| kev | INTEGER | No | 0 |  | 1 si está en CISA KEV. |
| malware | INTEGER | No | 0 |  | 1 si es un paquete malicioso (aviso MAL-). |
| exploit | INTEGER | No | 0 |  | 1 si existe un exploit público. |
| published | TEXT | Sí |  |  | Fecha de publicación de la vulnerabilidad. |

## alert_stats

Alertas de salud agregadas por día y tipo (deprecados, sin soporte, malware…).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| day | TEXT | No |  | PK | Día (AAAA-MM-DD, UTC). |
| kind | TEXT | No |  | PK | Tipo de alerta: deprecated, yanked, eol, malware, license… |
| product | TEXT | No |  | PK | Producto o paquete afectado (dato público). |
| count | INTEGER | No |  |  | Alertas de ese tipo en el día. |

## feature_events

Uso de funciones con seudónimo; solo con consentimiento de estadísticas (90 días).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| at | INTEGER | No |  |  | Fecha y hora (ms, UTC). |
| actor | TEXT | No |  |  | Seudónimo HMAC del usuario (no permite recuperar su identidad). |
| event | TEXT | No |  |  | Función usada, de una lista cerrada (p. ej. compare, export_pdf). |
| client | TEXT | No |  |  | Cliente: web, api, cli o vscode. |

**Índices**

| Índice | Columnas | Único |
|---|---|---|
| feature_events_at | at | No |

## db_stats_daily

Foto diaria del número de filas de cada tabla (crecimiento de la base de datos).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| day | TEXT | No |  | PK | Día de la foto (AAAA-MM-DD, UTC). |
| tbl | TEXT | No |  | PK | Nombre de la tabla. |
| rows | INTEGER | No |  |  | Número de filas. |
| bytes | INTEGER | Sí |  |  | Tamaño aproximado en bytes (si SQLite lo informa). |

## extension_events

Conteos diarios anónimos de la extensión de VS Code (escaneos y correcciones); sin usuario, IP ni proyecto (1 año).

| Columna | Tipo | Nulo | Por defecto | Clave | Descripción |
|---|---|---|---|---|---|
| day | TEXT | No |  | PK | Día (AAAA-MM-DD, UTC). |
| event | TEXT | No |  | PK | Evento de una lista cerrada: scan, quick_fix o fix_all. |
| count | INTEGER | No |  |  | Veces que ocurrió ese día (suma de todas las instalaciones; no identifica a nadie). |

## Relaciones

```mermaid
erDiagram
  users ||--o{ identities : "user_id"
  users ||--o{ sessions : "user_id"
  users ||--o{ consents : "user_id"
```
