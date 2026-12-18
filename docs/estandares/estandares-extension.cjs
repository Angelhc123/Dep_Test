// ESTANDARES_PROGRAMACION_EXTENSION – Estándares de Programación: Extensión de VS Code (formato APA 7, según docs/RUP/plantilla.js)
// Uso: node estandares-extension.cjs   (usa node_modules de docs/RUP; logo_upt.png en docs/RUP/ si existe)
// Contenido tomado de docs/estandares/ESTANDARES_PROGRAMACION_EXTENSION.md.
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
const INFORME = "Estándares de Programación — Extensión de VS Code";
const VERSION = "Versión 1.0";
const FECHA = "17/12/2026";
const ANIO = "2026";
const SIGLA = "EE";
const LOGO = path.join(__dirname, "..", "RUP", "logo_upt.png");
const SALIDA = path.join(__dirname, "ESTANDARES_PROGRAMACION_EXTENSION.docx");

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
    parrafo("Documento separado del de Estándares de Programación del Programa Principal porque la extensión es un **paquete independiente** (`depscan-vscode`, se empaqueta y publica como su propio `.vsix`), con tooling distinto (esbuild + `vsce` en vez de `tsc -b`, `@vscode/test-electron` para e2e) y una convención de nombres propia que se documenta explícitamente abajo. Verificado contra `apps/vscode/package.json`, `apps/vscode/tsconfig.json`, `apps/vscode/src/*.ts` y `apps/vscode/test/**`."),
    salto(),

    h1("1. Alcance y naturaleza del paquete"),
    ...vinetas([
      "Nombre del paquete: `depscan-vscode`. Versión actual: `0.2.0`. Publicador: `depscan-upt`.",
      "Punto de entrada: `./dist/extension.js` (bundle generado, no el `.ts` fuente).",
      "Depende de **`@depscan/core`** como librería (`\"devDependencies\": { \"@depscan/core\": \"*\" }`), igual que la CLI y la API: la extensión **no reimplementa** lógica de escaneo, parseo ni remediación. Toda la inteligencia viene del mismo motor.",
      "Se activa (`activationEvents`) cuando el espacio de trabajo contiene el manifiesto de cualquiera de los ecosistemas soportados: `package.json`, `requirements*.txt`, `pyproject.toml`, `Pipfile`, `pubspec.yaml`, `go.mod`, `Cargo.toml`, `composer.json`, `Gemfile`, `mix.exs`, `DESCRIPTION`, `renv.lock`, `Project.toml`, `pom.xml`, `build.gradle(.kts)`, `*.csproj`/`*.fsproj`, `packages.config`, `Package.swift`, `Podfile.lock`, `*.cabal`, `stack.yaml.lock`, `conanfile.txt`/`conanfile.py`, entre otros — es decir, la activación ya cubre los ~18 ecosistemas del motor, aunque la `description` del manifiesto (pensada para el Marketplace) todavía solo menciona npm y PyPI; si se actualiza la descripción pública, debe mantenerse esa coherencia.",
    ]),
    salto(),

    h1("2. Convención de nombres: identificadores y archivos en español"),
    parrafo("A diferencia del resto del programa (`packages/core`, `apps/api`, `apps/web`, `apps/cli`), donde los nombres de archivos, funciones y tipos están en **inglés** salvo los comentarios, en la extensión la convención deliberada es **nombrar en español tanto los archivos como los símbolos internos**, reservando el inglés solo para lo que impone la API de VS Code. Es intencional, no una inconsistencia a corregir."),
    parrafo("Archivos reales de `apps/vscode/src/`:"),
    ...tablaAPA("Archivos de la extensión", ["Archivo","Responsabilidad"], [2200,6826], [
      ["`extension.ts`", "Punto de entrada (`activate`/`deactivate`): nombre impuesto por la API de VS Code, no es español ni inglés \"de dominio\"."],
      ["`agente.ts`", "Registra el agente conversacional `@depscan` y sus *skills* para el chat de Copilot/VS Code."],
      ["`controlador.ts`", "Clase `Controlador`: orquesta un escaneo, guarda resultados, aplica correcciones."],
      ["`manifiestos.ts`", "Detecta manifiestos, ubica dependencias en el texto del archivo, decide si un hallazgo supera el umbral configurado."],
      ["`motor.ts`", "Clases `Motor` y `CacheArchivo`: envuelve `@depscan/core` con una caché en disco propia del editor."],
      ["`proveedores.ts`", "Registra los *providers* nativos de VS Code (diagnósticos, code actions, hover, etc.)."],
      ["`telemetria.ts`", "Clase `Telemetria`: conteos opcionales y anónimos."],
    ]),
    parrafo("Identificadores reales (todos camelCase, en español, con la excepción de los nombres que la API de VS Code exige en inglés):"),
    ...codigo(`export function activate(ctx: vscode.ExtensionContext): DepScanApi { ... }
registrarAgente(ctl, ctx);
registrarSkills(ctl);
registrarProveedores(ctl);
ctl.escanear();
ctl.corregirTodas();
ctl.buscarPaquete(nombre);
ctl.mostrarReporte();
esManifiesto(doc);
superaSeveridad(...);
aplicarVersion(...);
ubicarDependencia(...);`),
    parrafo("Reglas derivadas de este criterio:"),
    ...vinetas([
      "**Nombres de comando** (`vscode.commands.registerCommand`): siempre con el prefijo `depscan.` seguido de **camelCase en inglés**, porque son identificadores públicos de la API de VS Code, consumidos también por `package.json` (`contributes.commands`) y por el usuario a través de la paleta de comandos: `depscan.scanWorkspace`, `depscan.showReport`, `depscan.openFinding`, `depscan.fixOne`, `depscan.fixAllDirect`, `depscan.clearCache`, `depscan.contarQuickFix` (este último es un comando interno, de ahí que su nombre sí esté en español: no es una API pública para el usuario, solo lo dispara el propio Quick Fix del editor).",
      "**Tipos exportados hacia fuera de la extensión** (los que consumen las pruebas e2e o, potencialmente, otra extensión): en inglés cuando describen un concepto de la plataforma (`DepScanApi`), en español cuando describen un concepto de dominio propio (`HallazgoUbicado`).",
      "Mensajes al usuario (`vscode.window.showErrorMessage`, `showInformationMessage`) siempre en **español**, igual que en la aplicación web.",
    ]),
    salto(),

    h1("3. Compilación"),
    parrafo("`apps/vscode/tsconfig.json` extiende `tsconfig.base.json` (la misma base estricta que el resto del programa: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, ES2023) con overrides propios del entorno de extensión:"),
    ...codigo(`{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "noEmit": true,
    "composite": false,
    "declaration": false,
    "declarationMap": false,
    "types": ["node", "mocha"],
    "paths": { "@depscan/core": ["../../packages/core/src/index.ts"] },
    "rootDir": "../.."
  },
  "include": ["src", "test/e2e"]
}`),
    ...vinetas([
      "**`noEmit: true`**: `tsc` solo se usa para comprobar tipos; el bundle real lo genera `esbuild`, no el compilador de TypeScript.",
      "**`paths` apunta al código fuente de `@depscan/core`**, no al `.d.ts` compilado: mientras se desarrolla, los cambios en el motor se ven de inmediato en la extensión sin recompilar el core por separado.",
      "`types: [\"node\", \"mocha\"]` porque las pruebas e2e usan Mocha (impuesto por `@vscode/test-cli`), no Vitest.",
    ]),
    salto(),

    h1("4. Empaquetado y build"),
    parrafo("Scripts reales de `apps/vscode/package.json`:"),
    ...codigo(`{
  "build": "node esbuild.mjs",
  "watch": "node esbuild.mjs --watch",
  "package": "node esbuild.mjs --production && vsce package --no-dependencies -o depscan.vsix",
  "test:e2e": "node esbuild.mjs && vscode-test"
}`),
    ...vinetas([
      "El bundle de producción se genera con **esbuild** (`esbuild.mjs`), no con `tsc`, para que el `.vsix` final no dependa de `node_modules` en el editor del usuario.",
      "`vsce package --no-dependencies`: el empaquetado explícitamente **no** incluye `node_modules` (`--no-dependencies`), porque esbuild ya dejó todo resuelto dentro del bundle — evita un `.vsix` innecesariamente pesado.",
      "El `.vsix` resultante es un artefacto versionado de forma independiente al resto del monorepo (`depscan-vscode@0.2.0` puede no coincidir con la versión de `depscan@0.1.0` de la raíz).",
    ]),
    salto(),

    h1("5. Pruebas"),
    parrafo("Dos capas, con dos herramientas distintas según lo que prueban:"),
    parrafo("**1. Unitarias** (`apps/vscode/test/unit/*.test.ts`): usan **Vitest**, igual que el resto del programa — prueban funciones puras del módulo `manifiestos.ts`/`telemetria.ts` sin necesitar VS Code real. Mismo estilo que el resto del repositorio: `describe`/`it` en español, import de `../../src/<archivo>.js` con la extensión `.js` de rigor."),
    ...codigo(`import { describe, expect, it } from "vitest";
import {
  aplicarVersion,
  corregible,
  esManifiesto,
  mensajeDiagnostico,
  superaSeveridad,
  ubicarDependencia,
} from "../../src/manifiestos.js";`),
    parrafo("**2. Extremo a extremo** (`apps/vscode/test/e2e/extension.test.ts`): usan **Mocha** sobre **`@vscode/test-electron`** (`vscode-test`), porque necesitan un host real de VS Code levantado — Vitest no puede ejecutarse dentro del proceso del editor. Se corren con `npm run test:e2e`, que primero reconstruye el bundle (`esbuild.mjs`) y luego lanza `vscode-test`."),
    parrafo("No se mezclan los dos runners dentro de un mismo archivo: si una prueba necesita la API real de `vscode`, va a `test/e2e` con Mocha; si no la necesita, va a `test/unit` con Vitest."),
    salto(),

    h1("6. Telemetría y manejo de errores en comandos"),
    ...vinetas([
      "La telemetría (clase `Telemetria`) es **opcional por diseño**, verificada en cascada antes de registrar cualquier conteo: debe estar fuera de modo de pruebas (`ctx.extensionMode !== vscode.ExtensionMode.Test`), VS Code debe tener la telemetría global activada (`vscode.env.isTelemetryEnabled`) y el usuario debe tener `depscan.telemetry` en `true` en su configuración. Solo registra conteos de eventos (`scan`, `quick_fix`, `fix_all`), nunca nombres de proyecto, rutas ni identidad.",
      "Todo comando que ejecuta una acción asíncrona del usuario envuelve la llamada en `try/catch` y traduce la excepción a un mensaje legible en español con `vscode.window.showErrorMessage`, en vez de dejar que la excepción llegue sin capturar al host del editor:",
    ]),
    ...codigo(`const escanearConAviso = async () => {
  try {
    await ctl.escanear();
    telemetria.registrar("scan");
  } catch (e) {
    void vscode.window.showErrorMessage(\`DepScan no pudo escanear: \${(e as Error).message}\`);
  }
};`),
    ...vinetas([
      "Las llamadas a la API de notificaciones de VS Code que no necesitan esperarse se marcan con `void` explícito (`void vscode.window.showInformationMessage(...)`), misma convención que en el resto del programa para distinguir un fire-and-forget intencional de un `await` olvidado.",
      "Todo lo que se registra en `ctx.subscriptions` implementa `dispose()` (comandos, *providers*, la caché en disco, la telemetría) para que VS Code pueda liberar los recursos correctamente al desactivar la extensión.",
    ]),
    salto(),

    h1("7. Antes de empaquetar una nueva versión"),
    ...codigo(`npm run build -w depscan-vscode     # esbuild, falla si hay error de tipos relevante vía tsc previo
npm test -w depscan-vscode          # (si existe el alias) o: vitest run apps/vscode/test/unit
npm run test:e2e -w depscan-vscode  # mocha + vscode-test, host real del editor
npm run package -w depscan-vscode   # genera depscan.vsix`),
    parrafo("Subir de versión el `.vsix` (campo `version` en `apps/vscode/package.json`) es una decisión explícita, independiente de la versión del resto del monorepo."),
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
