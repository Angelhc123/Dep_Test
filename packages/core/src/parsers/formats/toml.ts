/**
 * Lector de TOML suficiente para manifiestos y lockfiles (pyproject.toml, poetry.lock,
 * uv.lock, pdm.lock, Pipfile, Cargo.lock…): tablas `[a.b]`, tablas de arreglos `[[a]]`,
 * claves con punto o entre comillas, cadenas básicas/literales (también multilínea),
 * números, booleanos, fechas (como texto), arreglos multilínea y tablas en línea.
 * No valida todo el estándar: ante algo que no entiende, lanza un error con la línea.
 */
export type TomlValue = string | number | boolean | TomlValue[] | TomlTable;
export interface TomlTable {
  [key: string]: TomlValue;
}

class Reader {
  i = 0;
  constructor(readonly s: string) {}
  get line() {
    return this.s.slice(0, this.i).split("\n").length;
  }
  fail(msg: string): never {
    throw new Error(`TOML inválido (línea ${this.line}): ${msg}`);
  }
  peek(n = 0) {
    return this.s[this.i + n];
  }
  startsWith(t: string) {
    return this.s.startsWith(t, this.i);
  }
  /** Espacios y tabuladores (no saltos de línea). */
  ws() {
    while (this.peek() === " " || this.peek() === "\t") this.i++;
  }
  /** Espacios, saltos de línea y comentarios (dentro de arreglos). */
  wsnl() {
    for (;;) {
      const c = this.peek();
      if (c === " " || c === "\t" || c === "\n" || c === "\r") this.i++;
      else if (c === "#") while (this.i < this.s.length && this.peek() !== "\n") this.i++;
      else return;
    }
  }
  endOfLine() {
    this.ws();
    if (this.peek() === "#") while (this.i < this.s.length && this.peek() !== "\n") this.i++;
    if (this.peek() === "\r") this.i++;
    if (this.i < this.s.length && this.peek() !== "\n") this.fail(`texto inesperado "${this.peek()}"`);
    this.i++;
  }
}

const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };

function basicString(r: Reader, multi: boolean): string {
  r.i += multi ? 3 : 1;
  if (multi && r.peek() === "\n") r.i++;
  else if (multi && r.startsWith("\r\n")) r.i += 2;
  let out = "";
  for (;;) {
    if (r.i >= r.s.length) r.fail("cadena sin cerrar");
    if (multi ? r.startsWith('"""') : r.peek() === '"') {
      r.i += multi ? 3 : 1;
      // """ seguido de comillas extra: forman parte de la cadena.
      while (multi && r.peek() === '"') {
        out += '"';
        r.i++;
      }
      return out;
    }
    const c = r.peek()!;
    if (!multi && c === "\n") r.fail("salto de línea en una cadena");
    if (c === "\\") {
      const n = r.peek(1)!;
      if (multi && (n === "\n" || n === "\r" || n === " ")) {
        r.i++;
        r.wsnl();
        continue;
      }
      if (n === "u" || n === "U") {
        const len = n === "u" ? 4 : 8;
        out += String.fromCodePoint(parseInt(r.s.slice(r.i + 2, r.i + 2 + len), 16));
        r.i += 2 + len;
        continue;
      }
      out += ESCAPES[n] ?? r.fail(`escape desconocido \\${n}`);
      r.i += 2;
      continue;
    }
    out += c;
    r.i++;
  }
}

function literalString(r: Reader, multi: boolean): string {
  const quote = multi ? "'''" : "'";
  r.i += quote.length;
  if (multi && r.peek() === "\n") r.i++;
  const end = r.s.indexOf(quote, r.i);
  if (end === -1) r.fail("cadena sin cerrar");
  const out = r.s.slice(r.i, end);
  if (!multi && out.includes("\n")) r.fail("salto de línea en una cadena");
  r.i = end + quote.length;
  return out;
}

function key(r: Reader): string[] {
  const parts: string[] = [];
  for (;;) {
    r.ws();
    const c = r.peek();
    if (c === '"') parts.push(basicString(r, false));
    else if (c === "'") parts.push(literalString(r, false));
    else {
      const m = /^[A-Za-z0-9_-]+/.exec(r.s.slice(r.i, r.i + 200));
      if (!m) r.fail("clave inválida");
      parts.push(m[0]);
      r.i += m[0].length;
    }
    r.ws();
    if (r.peek() !== ".") return parts;
    r.i++;
  }
}

function value(r: Reader): TomlValue {
  r.ws();
  const c = r.peek();
  if (r.startsWith('"""')) return basicString(r, true);
  if (c === '"') return basicString(r, false);
  if (r.startsWith("'''")) return literalString(r, true);
  if (c === "'") return literalString(r, false);
  if (c === "[") {
    r.i++;
    const arr: TomlValue[] = [];
    for (;;) {
      r.wsnl();
      if (r.peek() === "]") {
        r.i++;
        return arr;
      }
      arr.push(value(r));
      r.wsnl();
      if (r.peek() === ",") r.i++;
      else if (r.peek() !== "]") r.fail("se esperaba , o ]");
    }
  }
  if (c === "{") {
    r.i++;
    const t: TomlTable = {};
    r.ws();
    if (r.peek() === "}") {
      r.i++;
      return t;
    }
    for (;;) {
      const k = key(r);
      if (r.peek() !== "=") r.fail("se esperaba =");
      r.i++;
      setPath(r, t, k, value(r));
      r.ws();
      if (r.peek() === ",") r.i++;
      else if (r.peek() === "}") {
        r.i++;
        return t;
      } else r.fail("se esperaba , o }");
    }
  }
  const m = /^[^\s,\]}#]+/.exec(r.s.slice(r.i, r.i + 100));
  if (!m) r.fail("valor inválido");
  const raw = m[0];
  r.i += raw.length;
  if (raw === "true") return true;
  if (raw === "false") return false;
  const num = raw.replace(/_/g, "");
  if (/^[+-]?(\d+(\.\d+)?([eE][+-]?\d+)?|0x[0-9a-fA-F]+|inf|nan)$/.test(num)) return Number(num);
  return raw; // fechas y horas, como texto
}

function isTable(v: TomlValue | undefined): v is TomlTable {
  return typeof v === "object" && !Array.isArray(v);
}

function setPath(r: Reader, root: TomlTable, path: string[], v: TomlValue) {
  let t = root;
  for (const p of path.slice(0, -1)) {
    const next = t[p];
    if (next === undefined) t = t[p] = {};
    else if (isTable(next)) t = next;
    else r.fail(`la clave ${p} ya tiene un valor`);
  }
  t[path[path.length - 1]!] = v;
}

/** Tabla de destino de un encabezado `[a.b]` o `[[a.b]]` (el último elemento si es un arreglo). */
function tableAt(r: Reader, root: TomlTable, path: string[], array: boolean): TomlTable {
  let t = root;
  path.forEach((p, idx) => {
    const last = idx === path.length - 1;
    let next = t[p];
    if (last && array) {
      if (next === undefined) next = t[p] = [];
      if (!Array.isArray(next)) r.fail(`${p} no es un arreglo de tablas`);
      const item: TomlTable = {};
      next.push(item);
      t = item;
      return;
    }
    if (next === undefined) next = t[p] = {};
    if (Array.isArray(next)) {
      const lastItem = next[next.length - 1];
      if (!isTable(lastItem)) r.fail(`${p} no es una tabla`);
      t = lastItem;
    } else if (isTable(next)) t = next;
    else r.fail(`${p} no es una tabla`);
  });
  return t;
}

export function parseToml(text: string): TomlTable {
  const r = new Reader(text.replace(/^\uFEFF/, ""));
  const root: TomlTable = {};
  let current = root;
  while (r.i < r.s.length) {
    r.wsnl();
    if (r.i >= r.s.length) break;
    if (r.peek() === "[") {
      const array = r.peek(1) === "[";
      r.i += array ? 2 : 1;
      const path = key(r);
      if (!r.startsWith(array ? "]]" : "]")) r.fail("encabezado sin cerrar");
      r.i += array ? 2 : 1;
      current = tableAt(r, root, path, array);
      r.endOfLine();
      continue;
    }
    const k = key(r);
    if (r.peek() !== "=") r.fail("se esperaba =");
    r.i++;
    setPath(r, current, k, value(r));
    r.endOfLine();
  }
  return root;
}

/** Ayudantes de lectura tolerantes (los lockfiles no siempre traen todos los campos). */
export const tomlTable = (v: TomlValue | undefined): TomlTable => (isTable(v) ? v : {});
export const tomlArray = (v: TomlValue | undefined): TomlValue[] => (Array.isArray(v) ? v : []);
export const tomlString = (v: TomlValue | undefined): string | undefined =>
  typeof v === "string" ? v : undefined;
