// ESTANDARES_PROGRAMACION – Estándares de Programación: Programa principal (formato APA 7, según docs/RUP/plantilla.js)
// Uso: node estandares.js   (usa node_modules de docs/RUP; logo_upt.png en docs/RUP/ si existe)
// Contenido tomado de docs/estandares/ESTANDARES_PROGRAMACION.md.
const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell,
  AlignmentType, HeadingLevel, PageBreak, TableOfContents, Header, Footer,
  PageNumber, WidthType, BorderStyle, ShadingType, VerticalAlign, TabStopType,
  LevelFormat, HeightRule,
} = require(path.join(__dirname, "..", "RUP", "node_modules", "docx"));

// ================== DATOS ==================
const PROYECTO = "DepScan: Sistema Web de Detección y Remediación de Dependencias Vulnerables";
const CURSO = "{Nombre del Curso}";
const DOCENTE = "{Nombre del Docente}";
const INTEGRANTES = [
  ["Hernández Cruz, Angel Gadiel", "(2021070017)"],
  ["Sagua Ramos, Gustavo Alonso", "(2018062254)"],
  ["Podestá Condori, Richard Alexis", "(2022075743)"],
];
const INFORME = "Estándares de Programación — Programa Principal";
const VERSION = "Versión 1.0";
const FECHA = "17/12/2026";
const ANIO = "2026";
const SIGLA = "EP";
const LOGO = path.join(__dirname, "..", "RUP", "logo_upt.png");
const SALIDA = path.join(__dirname, "ESTANDARES_PROGRAMACION.docx");

const FONT = "Calibri";
const SIZE = 22;
const CW = 9026;

// ================== HELPERS ==================
const run = (text, o = {}) => new TextRun({ text, font: o.font ?? FONT, size: o.size ?? SIZE,
  bold: o.bold, italics: o.italics, color: o.color });

function md(text, o = {}) {
  const out = [];
  const re = /\*\*(.+?)\*\*|(?<![\w\\])\*(?!\s)(.+?)\*(?!\w)|`([^`]+)`/g;
  const plano = (t) => t.replace(/\\\*/g, "*");
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(run(plano(text.slice(last, m.index)), o));
    if (m[1] !== undefined) out.push(...md(m[1], { ...o, bold: true }));
    else if (m[2] !== undefined) out.push(...md(m[2], { ...o, italics: true }));
    else out.push(run(m[3], { ...o, font: "Consolas", size: (o.size ?? SIZE) - 2 }));
    last = re.lastIndex;
  }
  if (last < text.length) out.push(run(plano(text.slice(last)), o));
  return out;
}

const center = (children, o = {}) => new Paragraph({ alignment: AlignmentType.CENTER,
  spacing: { before: o.before ?? 0, after: o.after ?? 160 }, children });

const parrafo = (text) => new Paragraph({
  spacing: { line: 480, after: 0 }, indent: { firstLine: 720 }, alignment: AlignmentType.JUSTIFIED,
  children: md(text),
});

let nLista = 0;
const vinetas = (items) => items.map((t) => new Paragraph({
  numbering: { reference: "vinetas", level: 0 }, spacing: { line: 360, after: 60 }, children: md(t) }));
const numerada = (items) => { const inst = ++nLista; return items.map((t) => new Paragraph({
  numbering: { reference: "numeros", level: 0, instance: inst }, spacing: { line: 360, after: 60 }, children: md(t) })); };

const TITULOS = [];
const h1 = (t) => (TITULOS.push([t, 1]), new Paragraph({ heading: HeadingLevel.HEADING_1, children: [run(t, { size: 24, bold: true })] }));
const h2 = (t) => (TITULOS.push([t, 2]), new Paragraph({ heading: HeadingLevel.HEADING_2, children: [run(t, { bold: true })] }));
const salto = () => new Paragraph({ children: [new PageBreak()] });

const LN = { style: BorderStyle.SINGLE, size: 8, color: "000000" };
const NO = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
let nTabla = 0;

function celda(text, w, { header = false, top = false, bottom = false } = {}) {
  return new TableCell({
    width: { size: w, type: WidthType.DXA },
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    borders: { top: top ? LN : NO, bottom: bottom ? LN : NO, left: NO, right: NO },
    children: String(text).split("\n").map((l) => new Paragraph({ spacing: { after: 0 },
      children: md(l, { bold: header || undefined, size: 20 }) })),
  });
}

const rotulo = (tipo, n, titulo) => [
  new Paragraph({ spacing: { before: 240, after: 0 }, keepNext: true, children: [run(`${tipo} ${n}`, { bold: true })] }),
  new Paragraph({ spacing: { after: 120 }, keepNext: true, children: [run(titulo, { italics: true })] }),
];
const nota = (texto) => new Paragraph({ spacing: { before: 80, after: 240 },
  children: [run("Nota. ", { italics: true, size: 20 }), ...md(texto, { size: 20 })] });

function tablaAPA(titulo, columnas, anchos, filas, notaTxt = "Elaboración propia.") {
  nTabla++;
  const rows = [new TableRow({ tableHeader: true,
    children: columnas.map((c, i) => celda(c, anchos[i], { header: true, top: true, bottom: true })) })];
  filas.forEach((f, r) => {
    const last = r === filas.length - 1;
    rows.push(new TableRow({ cantSplit: true, children: columnas.map((_, i) => celda(f[i] ?? "", anchos[i], { bottom: last })) }));
  });
  return [
    ...rotulo("Tabla", nTabla, titulo),
    new Table({ width: { size: anchos.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: anchos, rows }),
    nota(notaTxt),
  ];
}

// bloque de código con fondo gris, fuente monoespaciada (no existe en las plantillas RUP originales)
function bloqueCodigo(code) {
  const lineas = code.replace(/\n$/, "").split("\n");
  return new Table({
    width: { size: CW, type: WidthType.DXA }, columnWidths: [CW],
    rows: [new TableRow({ children: [new TableCell({
      width: { size: CW, type: WidthType.DXA },
      margins: { top: 120, bottom: 120, left: 180, right: 180 },
      shading: { fill: "F3F3F3", type: ShadingType.CLEAR, color: "auto" },
      borders: { top: LN, bottom: LN, left: LN, right: LN },
      children: lineas.map((l) => new Paragraph({ spacing: { after: 0 },
        children: [new TextRun({ text: l.length ? l : " ", font: "Consolas", size: 18 })] })),
    })] })],
  });
}
const codigo = (code) => [new Paragraph({ spacing: { before: 60, after: 0 }, children: [] }), bloqueCodigo(code),
  new Paragraph({ spacing: { before: 0, after: 160 }, children: [] })];

const ref = (text) => new Paragraph({
  spacing: { line: 480, after: 0 }, indent: { left: 720, hanging: 720 }, children: md(text),
});

// ================== CARÁTULA ==================
function caratula() {
  const c = [];
  if (fs.existsSync(LOGO)) c.push(center([new ImageRun({ type: "png", data: fs.readFileSync(LOGO),
    transformation: { width: 104, height: 140 } })], { after: 300 }));
  c.push(
    center([run("UNIVERSIDAD PRIVADA DE TACNA", { font: "Arial", size: 28, bold: true })], { after: 240 }),
    center([run("FACULTAD DE INGENIERÍA", { font: "Arial", size: 24, bold: true })], { after: 80 }),
    center([run("Escuela Profesional de Ingeniería de Sistemas", { font: "Arial", size: 24, bold: true })], { after: 600 }),
    center([run("Proyecto ", { font: "Arial", size: 26, bold: true }),
            run(`“${PROYECTO}”`, { font: "Arial", size: 26, bold: true, italics: true })], { after: 600 }),
    center([run("Curso: ", { font: "Arial", size: 24 }), run(CURSO, { font: "Arial", size: 24, italics: true })], { after: 240 }),
    center([run("Docente: ", { font: "Arial", size: 24 }), run(DOCENTE, { font: "Arial", size: 24, italics: true })], { after: 600 }),
    new Paragraph({ spacing: { after: 160 }, children: [run("Integrantes:", { font: "Arial", size: 24 })] }),
  );
  for (const [nom, cod] of INTEGRANTES) c.push(new Paragraph({
    spacing: { after: 40 }, tabStops: [{ type: TabStopType.LEFT, position: 4300 }],
    children: [run(nom, { font: "Arial", size: 20, bold: true, italics: true }),
               run("\t" + cod, { font: "Arial", size: 20, bold: true, italics: true })],
  }));
  c.push(
    center([run("Tacna – Perú", { font: "Arial", size: 24, bold: true })], { before: 1400, after: 40 }),
    center([run(ANIO, { font: "Arial", size: 24, bold: true, italics: true })]),
    salto(),
  );
  return c;
}

function portadaInterna() {
  const R = (children, before = 0) => new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { before, after: 0 }, children });
  const tnr = (t, o = {}) => run(t, { font: "Times New Roman", size: 32, bold: true, ...o });
  const cols = ["Versión", "Hecha por", "Revisada por", "Aprobada por", "Fecha", "Motivo"];
  const a = [1100, 1600, 1600, 1600, 1300, 1826];
  const enc = new TableRow({ tableHeader: true, children: cols.map((c, i) => celda(c, a[i], { header: true, top: true, bottom: true })) });
  const f1 = new TableRow({ children: ["1.0", "A. G. Hernández Cruz", "", "", FECHA, "Versión original"].map((t, i) => celda(t, a[i], { bottom: true })) });
  return [
    ...Array.from({ length: 14 }, () => new Paragraph({ children: [] })),
    R([tnr(PROYECTO, { italics: true })]),
    R([tnr(INFORME)]),
    R([run(VERSION, { font: "Times New Roman", size: 20, bold: true })], 400),
    salto(),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240 }, children: [run("CONTROL DE VERSIONES", { bold: true, size: 24 })] }),
    new Table({ width: { size: CW, type: WidthType.DXA }, columnWidths: a, rows: [enc, f1] }),
    salto(),
  ];
}

function indice() {
  return [
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240 }, children: [run("ÍNDICE GENERAL", { bold: true, size: 24 })] }),
    new TableOfContents("Índice general", { hyperlink: true, headingStyleRange: "1-2",
      cachedEntries: TITULOS.filter(([, l]) => l <= 2).map(([title, level]) => ({ title, level, page: "" })) }),
    salto(),
  ];
}

// ================== CUERPO ==================
function cuerpo() {
  return [
    parrafo("Este documento describe las convenciones **ya aplicadas en el código real** del monorepo principal de DepScan, verificadas contra `tsconfig.base.json`, `eslint.config.js`, `.prettierrc` y el código fuente de `packages/core`, `apps/api`, `apps/web` y `apps/cli`. No cubre la extensión de VS Code (`apps/vscode`): sus estándares están en el documento separado de Estándares de Programación de la Extensión, porque es un paquete con tooling y convenciones de nombres distintas."),
    salto(),

    h1("1. Alcance"),
    parrafo("Aplica a los cuatro paquetes que comparten `tsconfig.base.json` y `eslint.config.js` en la raíz del repositorio:"),
    ...tablaAPA("Paquetes cubiertos", ["Paquete","Rol","Config propia"], [2200,3800,3026], [
      ["`packages/core`", "Motor del escáner (sin dependencias de runtime)", "`packages/core/tsconfig.json`"],
      ["`apps/api`", "Servidor Fastify + SQLite", "`apps/api/tsconfig.json`"],
      ["`apps/web`", "Interfaz React + Vite", "`apps/web/tsconfig.json`, Tailwind"],
      ["`apps/cli`", "Línea de comandos", "`apps/cli/tsconfig.json`"],
    ]),
    salto(),

    h1("2. Lenguaje y compilador"),
    parrafo("Todo el stack está en **TypeScript**, compilado con las opciones de `tsconfig.base.json` que cada paquete extiende:"),
    ...codigo(`{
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
}`),
    parrafo("Puntos que todo el código debe respetar porque el compilador los exige:"),
    ...vinetas([
      "**`strict: true`**: nada de `any` implícito, variables y parámetros deben tener tipo inferible o explícito, `null`/`undefined` se controlan explícitamente.",
      "**`noUncheckedIndexedAccess: true`**: acceder a un arreglo o `Record` por índice devuelve `T | undefined`, no `T`. Por eso el código usa comprobaciones (`if (x) …`) o el operador `!` solo cuando ya se verificó la existencia a mano (ver `packages/core/src/scan.ts`, línea 55: `MIGRATIONS[v]!` tras el `for` que ya garantiza el rango).",
      "**`noImplicitOverride: true`**: cualquier método que sobrescribe uno de una clase base debe llevar `override` explícito.",
      "**Módulos `NodeNext`**: las importaciones relativas usan **siempre la extensión `.js`**, aunque el archivo fuente sea `.ts` (regla de resolución de módulos ESM de Node). Nunca se omite la extensión ni se usa `.ts` en el import.",
    ]),
    ...codigo(`import { buildRemediation } from "./analysis/remediation.js";
import type { CveEnricher, VulnSource } from "./sources/ports.js";`),
    parrafo("`packages/core` compila además con `composite: true` y `declaration: true`: genera sus `.d.ts` porque `apps/api`, `apps/cli` y la extensión de VS Code lo consumen como librería (`@depscan/core`), no como código fuente copiado."),
    salto(),

    h1("3. Formato automático (Prettier)"),
    parrafo("Configuración real, `.prettierrc` en la raíz:"),
    ...codigo(`{
  "printWidth": 110,
  "semi": true,
  "singleQuote": false,
  "trailingComma": "all"
}`),
    ...vinetas([
      "Ancho de línea: **110 caracteres**.",
      "**Siempre punto y coma** al final de sentencia.",
      "**Comillas dobles**, nunca simples, en strings de TypeScript/JavaScript (las plantillas con backticks se usan para interpolación, no por preferencia de comillas).",
      "**Trailing comma `\"all\"`**: toda lista multilínea (parámetros, arrays, objetos) lleva coma final, incluido el último elemento.",
    ]),
    parrafo("Se aplica con `npm run format` (`prettier --write .`) y se verifica que el código ya esté formateado antes de cualquier commit relevante."),
    salto(),

    h1("4. Linter (ESLint)"),
    parrafo("Configuración real, `eslint.config.js`:"),
    ...vinetas([
      "Base: `js.configs.recommended` + `tseslint.configs.recommended` (reglas recomendadas de ESLint y de `typescript-eslint`, **sin** el perfil `strict-type-checked`; es decir, se apoya en el compilador estricto de TypeScript para la seguridad de tipos, y en ESLint para el resto).",
      "`apps/web/**/*.{ts,tsx}` añade `eslint-plugin-react-hooks` con sus reglas recomendadas (reglas de los hooks de React: dependencias de `useEffect`, orden de llamada, etc.) — **solo** en la web; el motor, la API y la CLI no usan React y no cargan ese plugin.",
      "Variables globales de Node (`globals.node`) para todo el monorepo; `globals.browser` se añade únicamente a `apps/web`.",
      "Están explícitamente excluidos del lint: `dist/`, `coverage/`, `reports/`, `docs/RUP/`, los proyectos de laboratorio de otro curso (`si784-2026-ii-*`, `labssegundaUNidad/`), `.features-gen/`, `.stryker-tmp/` y `benchmark/results/`.",
    ]),
    parrafo("Se ejecuta con `npm run lint` (`eslint .`) y debe pasar sin errores antes de integrar cualquier cambio."),
    salto(),

    h1("5. Nombres de archivos"),
    ...tablaAPA("Convenciones de nombres de archivos", ["Carpeta","Convención","Ejemplos reales"], [2800,2900,3326], [
      ["`packages/core/src/**` (lógica, adaptadores)", "**kebab-case**, un archivo por responsabilidad", "`depsdev-client.ts`, `github-source.ts`, `cwe-guidance.ts`, `lockfile.ts`"],
      ["`packages/core/test/**`", "igual nombre que el módulo que prueba + `.test.ts`", "`cvss.test.ts`, `files.test.ts`, `ecosistemas-fase4.test.ts`"],
      ["`apps/web/src/pages/**`", "**PascalCase.tsx**, un componente de página por archivo, nombre = nombre del componente exportado", "`NewScan.tsx`, `Compare.tsx`, `History.tsx`"],
      ["`apps/web/src/components/**`", "**PascalCase.tsx** si exporta un único componente principal; **minúscula.tsx** si exporta varios componentes relacionados", "`AlertsPanel.tsx`, `DependenciesTable.tsx` (uno) · `charts.tsx`, `ui.tsx` (varios: `Bars`, `Donut`, `Card`, `Spinner`…)"],
      ["`apps/web/src/lib/**`", "**camelCase.ts**, sin componentes, solo lógica/cliente HTTP", "`api.ts`, `auth.ts`, `format.ts`, `manifests.ts`, `router.ts`"],
      ["`apps/api/src/**`", "camelCase o nombre simple en minúscula según el módulo", "`app.ts`, `db.ts`, `analytics.ts`, `telemetry.ts`"],
      ["`apps/cli/src/**`", "`index.ts` como único punto de entrada", "—"],
    ]),
    parrafo("No se usan mayúsculas en nombres de archivo fuera de `apps/web` (ni en `core`, ni en `api`, ni en `cli`): esa es una convención exclusiva de React, donde el nombre del archivo debe calzar con el del componente exportado."),
    salto(),

    h1("6. Nombres de identificadores"),
    ...vinetas([
      "**Funciones y variables**: `camelCase`. Ejemplos reales: `resolveProject`, `buildFinding`, `normalizeVulnerability`, `countUnique`.",
      "**Tipos, interfaces, clases y componentes React**: `PascalCase`. Ejemplos: `interface ScanReport`, `interface Finding`, `class Database`, `class ApiError extends Error`, componente `function NewScan()`.",
      "**Constantes exportadas de configuración/límites**: `UPPER_SNAKE_CASE`. Ejemplos reales de `packages/core/src/scan.ts`: `export const SCANNER_VERSION = \"0.1.0\";` y `export const MAX_HEALTH_PACKAGES = 400;`.",
      "**Interfaces de puerto** (arquitectura hexagonal, `sources/ports.ts`): se nombran con el sufijo que describe su rol, no su implementación — `VulnSource`, `CveEnricher`, `RegistrySource`, `KevSource`, `EpssSource`, `ExploitSource`, `LifecycleSource`, `PackageMetadataSource`, `DependencyGraphSource`.",
      "**Clases adaptadoras** que implementan un puerto: sufijo `Client` cuando hablan con una API externa concreta — `OsvClient`, `NvdClient`, `KevClient`, `EpssClient`, `DepsDevClient`, `EndoflifeClient`, `OssIndexClient`, `ExploitsClient`. El nombre de la clase identifica la fuente real; el puerto que implementa identifica el rol abstracto.",
      "Nunca se usan prefijos húngaros (`strName`, `iCount`) ni abreviaturas no estándar; si existe una abreviatura de dominio aceptada (`cve`, `cvss`, `osv`, `nvd`, `kev`, `epss`, `sbom`, `purl`, `vex`) se usa en minúscula dentro de un identificador camelCase (`cvss3BaseScore`, `purlWithoutVersion`).",
    ]),
    salto(),

    h1("7. Módulos e imports"),
    ...vinetas([
      "**ESM puro** en todo el repositorio (`\"type\": \"module\"`), nunca `require`/`module.exports`.",
      "**Nunca exports por defecto** en `packages/core`: todo se exporta con nombre (`export function`, `export const`, `export interface`), para que los imports sean explícitos y el árbol de dependencias quede trazable.",
      "**`import type`** para todo lo que es solo tipo, nunca mezclado sin marcar.",
      "Orden habitual de imports en un archivo: (1) dependencias externas de Node o de npm, (2) módulos internos del propio paquete por ruta relativa, (3) tipos (`import type`) casi siempre al final o agrupados aparte.",
      "El motor (`packages/core`) **no importa nada** de `apps/api`, `apps/web` ni `apps/cli`: la dependencia va siempre de las aplicaciones hacia el core, nunca al revés. Es la regla central de la arquitectura hexagonal del proyecto; se respeta por disciplina de diseño, documentada en el ADR-007 (`docs/decisiones/`).",
    ]),
    salto(),

    h1("8. Comentarios y documentación en el código"),
    parrafo("Comentario corto en **español**, estilo JSDoc de una línea (`/** ... */`), **solo sobre lo que el nombre no deja claro**: una regla de negocio, una unidad, un límite, una referencia a la documentación del proyecto. Ejemplos reales:"),
    ...codigo(`/** Fallas únicas (por ID) que cumplen la condición. */
function countUnique(...) { ... }

/** Máximo de paquetes cuyo estado se revisa en el registro por escaneo (directas primero). */
export const MAX_HEALTH_PACKAGES = 400;`),
    ...vinetas([
      "Nunca se documenta lo obvio (`/** obtiene el usuario */ function getUser()`); si hace falta explicar qué hace una función para entenderla, el nombre está mal elegido, no falta comentario.",
      "Cuando una decisión de diseño no es evidente leyendo el código, el comentario referencia el documento que la sustenta en vez de repetir la justificación completa inline: `// Privacidad (Ley 29733): consentimiento para analíticas y auditoría de accesos del administrador.` (en `apps/api/src/db.ts`), o referencias directas a `docs/planificacion/PLAN_AMPLIACION.md §13.6` y a los ADR correspondientes.",
      "No se dejan bloques de comentarios multilínea a modo de documentación extensa dentro del código fuente; la documentación extensa vive en `docs/`.",
    ]),
    salto(),

    h1("9. Manejo de errores"),
    parrafo("Dos registros distintos, según la capa:"),
    parrafo("**1. Funciones puras de análisis/parseo** (dentro de `packages/core`): ante una entrada inválida pero *esperable* (un vector CVSS mal formado, una versión no resoluble, un manifiesto sin la clave esperada), **devuelven `null` o `undefined`**, nunca lanzan. Ejemplo real, `packages/core/test/cvss.test.ts`:"),
    ...codigo(`expect(cvss3BaseScore("CVSS:3.1/AV:N/AC:L")).toBeNull();`),
    parrafo("El código que llama decide qué hacer con el `null` (omitir, marcar como `unknown`, etc.), sin `try/catch` de por medio."),
    parrafo("**2. Bordes de E/S** (HTTP, base de datos, sistema de archivos): sí se usan excepciones, con una clase de error propia cuando el llamador necesita más que un mensaje. Ejemplo real, `apps/web/src/lib/api.ts`:"),
    ...codigo(`export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}`),
    parrafo("La API Fastify responde con el código HTTP correspondiente y un cuerpo `{ error: \"...\" }`; el cliente web reconstruye un `ApiError` con ese mismo código para que la UI pueda distinguir, por ejemplo, un 401 de un 500."),
    ...vinetas([
      "Nunca se usa `any` para silenciar un error de tipos; si TypeScript se queja, se corrige el tipo o se usa una aserción puntual y explícita donde ya se validó el valor a mano (nunca una aserción \"a ciegas\").",
      "Las promesas que se disparan sin esperar su resultado (fire-and-forget) se marcan explícitamente con `void` para que quede claro que es intencional, no un `await` olvidado (convención visible también en la extensión, p. ej. `void vscode.window.showErrorMessage(...)`).",
    ]),
    salto(),

    h1("10. Pruebas"),
    ...vinetas([
      "Runner único para todo TypeScript del monorepo: **Vitest**. Nunca Jest ni Mocha en `core`/`api`/`web`/`cli` (Mocha solo aparece en la extensión de VS Code, para las pruebas e2e dentro del propio editor).",
      "Estructura: `describe(\"nombreDeLaFunción\", () => { it(\"hace tal cosa\", () => {...}) })`, con las descripciones de los `it` **en español** y en modo indicativo.",
      "Para funciones con muchos casos de entrada/salida se usa `it.each` con una tabla de tuplas, no un `it` por caso copiado y pegado. Ejemplo real, `packages/core/test/cvss.test.ts`:",
    ]),
    ...codigo(`it.each([
  ["CVSS:3.0/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H", 9.8],
  ["CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H", 10],
])("%s → %d", (vector, expected) => {
  expect(cvss3BaseScore(vector)).toBe(expected);
});`),
    ...vinetas([
      "Las pruebas de integración contra fuentes externas (OSV, NVD…) usan **respuestas grabadas** (fixtures), nunca hacen una llamada real a internet durante `npm test`.",
      "Comandos: `npm test` (todo), `npm run test:unit`, `npm run test:integration`, `npm run test:coverage` (meta declarada: cobertura ≥ 80 % en `packages/core`), `npm run test:mutation` (Stryker), `npm run test:ui` / `test:acceptance` (Playwright, extremo a extremo sobre la web).",
    ]),
    salto(),

    h1("11. Backend (Fastify)"),
    parrafo("Cada ruta se tipa con los genéricos de Fastify en vez de castear el `request` a mano. Patrón real de `apps/api/src/app.ts`:"),
    ...codigo(`app.get<{ Querystring: { range?: RangeKey } }>("/api/metrics", async (req, reply) => { ... });
app.post<{ Body: ScanBody }>("/api/scans", async (req, reply) => { ... });
app.get<{ Params: { id: string } }>("/api/scans/:id", async (req, reply) => { ... });`),
    ...vinetas([
      "Los códigos de salida/estado HTTP son explícitos (`reply.code(...)`), nunca implícitos.",
      "La validación de entrada usa JSON Schema de Fastify más guardas de tipo en el core; no se usa una librería externa de validación (`zod`, `yup`, etc.).",
    ]),

    h1("12. Frontend (React)"),
    ...vinetas([
      "Componentes funcionales con hooks, nunca componentes de clase.",
      "Un componente de página = un archivo en `pages/`, con el mismo nombre (PascalCase).",
      "Datos remotos siempre a través de **TanStack Query** (`useQuery`/`useMutation`), nunca `fetch` directo dentro de un componente — el `fetch` vive en `lib/api.ts` detrás de funciones con nombre.",
      "Estilos con **Tailwind CSS** utilitario; no se escriben hojas de estilo `.css` por componente salvo casos muy puntuales.",
      "`eslint-plugin-react-hooks` en modo recomendado es obligatorio y sin excepciones: las reglas de dependencias de `useEffect` no se silencian con comentarios `// eslint-disable`.",
    ]),
    salto(),

    h1("13. Antes de integrar un cambio"),
    parrafo("En este orden, todo debe pasar:"),
    ...codigo(`npm run lint        # eslint .
npm run typecheck   # tsc -b (core, api, cli) + tsc -p apps/web --noEmit
npm test            # vitest run`),
    parrafo("El CI (`.github/workflows/ci.yml`) ejecuta exactamente estos pasos, más el build y el propio DepScan escaneándose a sí mismo."),
  ];
}

// ================== DOCUMENTO ==================
const doc = new Document({
  features: { updateFields: true },
  numbering: { config: [
    { reference: "vinetas", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 1080, hanging: 360 } } } }] },
    { reference: "numeros", levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 1080, hanging: 360 } } } }] },
  ] },
  styles: {
    default: { document: { run: { font: FONT, size: SIZE } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: 24, bold: true, color: "000000" },
        paragraph: { alignment: AlignmentType.CENTER, spacing: { before: 240, after: 240 }, outlineLevel: 0, keepNext: true } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: SIZE, bold: true, color: "000000" },
        paragraph: { spacing: { before: 240, after: 120 }, outlineLevel: 1, keepNext: true } },
      { id: "TOC1", name: "toc 1", basedOn: "Normal", next: "Normal", run: { bold: true }, paragraph: { spacing: { after: 60 } } },
      { id: "TOC2", name: "toc 2", basedOn: "Normal", next: "Normal", paragraph: { indent: { left: 440 }, spacing: { after: 60 } } },
    ],
  },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 },
      margin: { top: 1440, bottom: 1440, left: 1440, right: 1440, header: 708, footer: 708 } } },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT,
      children: [new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: SIZE })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [
      run(`${SIGLA} — ${PROYECTO}  |  Página `, { size: 14 }),
      new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 14 }),
      run(" de ", { size: 14 }),
      new TextRun({ children: [PageNumber.TOTAL_PAGES], font: FONT, size: 14 })] })] }) },
    children: (() => { const c = cuerpo(); return [...caratula(), ...portadaInterna(), ...indice(), ...c]; })(),
  }],
});

Packer.toBuffer(doc).then((b) => { fs.writeFileSync(SALIDA, b); console.log("OK", SALIDA); });
