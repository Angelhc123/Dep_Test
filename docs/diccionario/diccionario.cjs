// DICCIONARIO_DATOS – Diccionario de datos de DepScan (formato APA 7, según docs/RUP/plantilla.js)
// Uso: node diccionario.cjs   (usa node_modules de docs/RUP; logo_upt.png en docs/RUP/ si existe)
// A diferencia de los demás generadores, este SÍ parsea docs/diccionario/DICCIONARIO_DATOS.md en vez de
// copiar su contenido a mano: ese archivo ya se regenera solo desde el esquema real de la base
// (scripts/diccionario-datos.js), así que copiarlo a mano se desincronizaría en cada migración nueva.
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
const INFORME = "Diccionario de Datos";
const VERSION = "Versión 1.0";
const FECHA = "17/12/2026";
const ANIO = "2026";
const SIGLA = "DD";
const LOGO = path.join(__dirname, "..", "RUP", "logo_upt.png");
const SALIDA = path.join(__dirname, "DICCIONARIO_DATOS.docx");
const FUENTE_MD = path.join(__dirname, "DICCIONARIO_DATOS.md");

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
// Quita enlaces markdown [texto](#ancla) dejando solo el texto (Word no usa esas anclas internas).
function quitarEnlaces(t) {
  return t.replace(/\[([^\]]+)\]\(#[^)]+\)/g, "$1");
}

// Reparte el ancho de cada columna según el largo de su contenido (encabezado incluido),
// con un mínimo por columna, normalizado para sumar exactamente CW.
function anchosProporcionales(encabezados, filas) {
  const n = encabezados.length;
  const largos = encabezados.map((h, i) => {
    let max = h.length;
    for (const f of filas) max = Math.max(max, (f[i] ?? "").length);
    return Math.max(max, 3);
  });
  const total = largos.reduce((a, b) => a + b, 0);
  let anchos = largos.map((l) => Math.round((l / total) * CW));
  const minimo = Math.max(400, Math.floor(CW / (n * 4)));
  anchos = anchos.map((a) => Math.max(a, minimo));
  let suma = anchos.reduce((a, b) => a + b, 0);
  if (suma > CW) {
    const exceso = suma - CW;
    const sobrePiso = anchos.map((a) => Math.max(0, a - minimo));
    const totalSobrePiso = sobrePiso.reduce((a, b) => a + b, 0) || 1;
    anchos = anchos.map((a, idx) => Math.max(minimo, a - Math.round((sobrePiso[idx] / totalSobrePiso) * exceso)));
  }
  suma = anchos.reduce((a, b) => a + b, 0);
  anchos[anchos.length - 1] += CW - suma;
  if (anchos[anchos.length - 1] < minimo) {
    const falta = minimo - anchos[anchos.length - 1];
    anchos[anchos.length - 1] = minimo;
    anchos[0] = Math.max(minimo, anchos[0] - falta);
  }
  return anchos;
}

// Parser genérico: convierte el markdown del diccionario de datos en elementos docx,
// reutilizando los mismos helpers (h1, parrafo, vinetas, tablaAPA, codigo) que los demás
// generadores. Evita transcribir a mano las 17 tablas del esquema.
function cuerpo() {
  const texto = fs.readFileSync(FUENTE_MD, "utf8");
  const lineas = texto.split(/\r?\n/);
  const out = [];
  let i = 0;

  const esSeparadorTabla = (l) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l.trim());
  const partirFila = (l) => {
    let s = l.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map((c) => quitarEnlaces(c.trim()));
  };

  while (i < lineas.length) {
    const linea = lineas[i];
    const l = linea.trim();

    if (l === "" ) { i++; continue; }

    // Título principal del .md: ya está en la carátula/portada interna, se omite.
    if (/^#\s/.test(l)) { i++; continue; }

    // Cita de advertencia (generado automáticamente...): una o más líneas seguidas con "> "
    if (l.startsWith(">")) {
      const partes = [];
      while (i < lineas.length && lineas[i].trim().startsWith(">")) {
        partes.push(lineas[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      out.push(new Paragraph({
        spacing: { line: 480, after: 160 }, indent: { left: 720 },
        children: md(partes.join(" "), { italics: true }),
      }));
      continue;
    }

    // Encabezado de sección: ## Nombre
    if (/^##\s/.test(l)) {
      out.push(h1(l.replace(/^##\s*/, "")));
      i++;
      continue;
    }

    // Bloque de código (mermaid u otro)
    if (l.startsWith("```")) {
      i++;
      const code = [];
      while (i < lineas.length && !lineas[i].trim().startsWith("```")) { code.push(lineas[i]); i++; }
      i++; // cierra ```
      out.push(...codigo(code.join("\n")));
      continue;
    }

    // Tabla markdown: línea con "|" seguida de la línea separadora "---"
    if (l.startsWith("|") && i + 1 < lineas.length && esSeparadorTabla(lineas[i + 1])) {
      const encabezados = partirFila(l);
      i += 2;
      const filas = [];
      while (i < lineas.length && lineas[i].trim().startsWith("|")) {
        filas.push(partirFila(lineas[i]));
        i++;
      }
      const anchos = anchosProporcionales(encabezados, filas);
      out.push(...tablaAPA(encabezados.join(" / "), encabezados, anchos, filas));
      continue;
    }

    // Línea de lista "- texto"
    if (/^[-*]\s/.test(l)) {
      const items = [];
      while (i < lineas.length && /^[-*]\s/.test(lineas[i].trim())) {
        items.push(lineas[i].trim().replace(/^[-*]\s/, ""));
        i++;
      }
      out.push(...vinetas(items));
      continue;
    }

    // Párrafo normal (acumula líneas seguidas sin línea en blanco)
    {
      const partes = [l];
      i++;
      while (i < lineas.length && lineas[i].trim() !== "" && !/^#{1,6}\s/.test(lineas[i].trim())
             && !lineas[i].trim().startsWith("|") && !lineas[i].trim().startsWith("```")
             && !/^[-*]\s/.test(lineas[i].trim())) {
        partes.push(lineas[i].trim());
        i++;
      }
      out.push(parrafo(partes.join(" ")));
    }
  }
  return out;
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
