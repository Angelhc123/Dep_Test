# ADR-013: Priorización P0–P6 con CISA KEV, EPSS y exploits públicos

- Estado: aceptada
- Fecha: 2026-12-13

## Contexto

Hasta ahora el semáforo dependía solo de la severidad (CVSS o etiqueta del aviso): crítica y alta en rojo, media y
desconocida en amarillo, baja en verde. La severidad mide el **daño posible**, no si alguien está atacando esa falla.
Un CVSS 9.8 que nadie explota puede ser menos urgente que un CVSS 6.5 que aparece en campañas de ransomware.

Además, desde 2024 NVD acumula retraso y muchas CVE recientes no tienen CVSS oficial.

## Decisión

1. **Fuentes de priorización** (todas gratuitas, opcionales y con caché de 24 h):
   - **CISA KEV**: catálogo de CVE explotadas activamente. Se descarga un único JSON al día.
   - **FIRST EPSS**: probabilidad de explotación en 30 días (0–1), consultada en lote.
   - **Exploits públicos**: Metasploit (módulos `exploit` y `auxiliary`) y, en segundo lugar, Exploit-DB. Cada uno
     es un archivo de ~11 MB que se descarga una vez al día; solo se guarda el índice CVE → exploits.
   - **CISA Vulnrichment**: respaldo de NVD para el CVSS y el CWE (contenedor ADP de CISA y, si falta, el del CNA).
2. **Precedencia del CVSS:** NVD > Vulnrichment > vector de OSV > etiqueta de OSV. Vulnrichment nunca reemplaza un
   dato de NVD, y el CWE del aviso original siempre gana. Cada dato guarda su origen en `provenance`.
3. **Prioridad por falla** (`analysis/priority.ts`), con orden fijo:

   | Prioridad | Condición                                              | Semáforo |
   | --------- | ------------------------------------------------------ | -------- |
   | P0        | Paquete malicioso (`MAL-`)                             | rojo     |
   | P1        | En CISA KEV                                            | rojo     |
   | P2        | Crítica/alta **y** (exploit público **o** EPSS ≥ 10 %) | rojo     |
   | P3        | Crítica/alta                                           | rojo     |
   | P4        | Media **y** (exploit público **o** EPSS ≥ 10 %)        | rojo     |
   | P5        | Media o desconocida                                    | amarillo |
   | P6        | Baja                                                   | verde    |

   El hallazgo toma la prioridad más urgente de sus fallas, y el reporte la más urgente de sus hallazgos. El orden de
   los hallazgos es: prioridad, severidad, directas primero, EPSS, CVSS y nombre.

4. **Umbral de EPSS = 10 %** (`DEFAULT_EPSS_THRESHOLD`, configurable con `epssThreshold`). Una CVE con EPSS ≥ 10 %
   está, según la documentación de FIRST, en torno al 5 % de las CVE con más probabilidad de explotarse; es un corte
   habitual para separar lo explotable del ruido.
5. **Compatibilidad:** sin datos de KEV, EPSS ni exploits (fuentes desactivadas, caídas o reportes antiguos), P2 cae en
   P3 y P4 en P5: el semáforo y el orden son **idénticos** a los anteriores. Lo comprueba
   `priorizacion.test.ts › sin estas fuentes, el resultado es el de siempre`.
6. **Ninguna fuente puede romper el escaneo:** si una falla, el escaneo termina, la fuente queda como `unavailable` o
   `partial` en `sourcesStatus` y se añade una advertencia.
7. **Configuración:** en la API todas están activas; se apagan con `SOURCES_OFF=kev,epss,vulnrichment,exploits`. En la
   CLI, KEV, EPSS y Vulnrichment están activas (`--no-priority` las apaga) y los exploits se piden con `--exploits`. La
   extensión de VS Code usa KEV, EPSS y Vulnrichment (no descarga los ~22 MB de exploits).

KEV y EPSS **no cambian la severidad**: priorizan, no recalifican. Por eso `summary.bySeverity` no cambia al activarlos
y se añaden aparte `summary.kev` y `summary.exploits`.

## Alternativas descartadas

- **Sumar KEV/EPSS al CVSS en una sola nota:** mezcla daño y probabilidad en un número difícil de explicar y de auditar.
- **Usar EPSS como único criterio:** EPSS es una probabilidad, no un hecho; KEV (explotación confirmada) va por encima.
- **Bases comerciales (VulnCheck KEV, Snyk):** de pago; quedan fuera del alcance.
