/**
 * Lector de YAML suficiente para lockfiles (pnpm-lock.yaml, yarn.lock de Yarn Berry,
 * pubspec.lock…): mapas por indentación, listas `- x`, claves y valores con comillas,
 * mapas y listas en línea (`{a: 1}`, `[a, b]`) y comentarios. No admite anclas, etiquetas
 * ni bloques `|`/`>` (que los lockfiles no usan para datos relevantes: se leen como texto).
 */
export type YamlValue = string | number | boolean | null | YamlValue[] | YamlMap;
export interface YamlMap {
  [key: string]: YamlValue;
}

interface Line {
  indent: number;
  text: string;
  n: number;
}

/** Quita un comentario `# …` que no esté dentro de comillas. */
function stripComment(s: string): string {
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q && s[i - 1] !== "\\") q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "#" && (i === 0 || s[i - 1] === " ")) return s.slice(0, i).trimEnd();
  }
  return s.trimEnd();
}

function unquote(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\(["\\nt])/g, (_, c: string) => ({ n: "\n", t: "\t" })[c] ?? c);
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

/** Separa por comas de primer nivel (respetando comillas y llaves/corchetes). */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let q: string | null = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = s.slice(start).trim();
  if (last) out.push(last);
  return out;
}

/** Posición del ":" que separa clave y valor (fuera de comillas y seguido de espacio o fin). */
function colonAt(s: string): number {
  let q: string | null = null;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (c === ":" && depth === 0 && (i === s.length - 1 || s[i + 1] === " ")) return i;
  }
  return -1;
}

function scalar(raw: string): YamlValue {
  const s = raw.trim();
  if (s === "" || s === "~" || s === "null") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (s.startsWith("{") && s.endsWith("}")) {
    const m: YamlMap = {};
    for (const part of splitTop(s.slice(1, -1))) {
      const at = colonAt(part);
      if (at === -1) m[unquote(part)] = null;
      else m[unquote(part.slice(0, at).trim())] = scalar(part.slice(at + 1));
    }
    return m;
  }
  if (s.startsWith("[") && s.endsWith("]")) return splitTop(s.slice(1, -1)).map(scalar);
  if (s.startsWith('"') || s.startsWith("'")) return unquote(s);
  if (/^-?\d+(\.\d+)?$/.test(s) && !/^0\d/.test(s)) return Number(s);
  return s;
}

export function parseYaml(text: string): YamlValue {
  const lines: Line[] = [];
  text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .forEach((raw, idx) => {
      if (/^\s*(#|$)/.test(raw) || raw.startsWith("---") || raw.startsWith("...")) return;
      const text = stripComment(raw);
      if (!text.trim()) return;
      lines.push({ indent: raw.length - raw.trimStart().length, text: text.trim(), n: idx + 1 });
    });
  let pos = 0;

  function block(indent: number): YamlValue {
    const first = lines[pos];
    if (!first || first.indent < indent) return null;
    if (first.text.startsWith("- ") || first.text === "-") {
      const arr: YamlValue[] = [];
      const at = first.indent;
      while (pos < lines.length && lines[pos]!.indent === at && /^-( |$)/.test(lines[pos]!.text)) {
        const item = lines[pos]!.text.slice(1).trim();
        pos++;
        if (!item) arr.push(block(at + 1));
        else if (colonAt(item) !== -1 && !item.startsWith("{")) {
          // "- clave: valor" abre un mapa cuyo resto está más indentado.
          lines.splice(pos, 0, { indent: at + 2, text: item, n: lines[pos - 1]!.n });
          arr.push(block(at + 2));
        } else arr.push(scalar(item));
      }
      return arr;
    }
    const map: YamlMap = {};
    const at = first.indent;
    while (pos < lines.length && lines[pos]!.indent === at && !/^-( |$)/.test(lines[pos]!.text)) {
      const { text, n } = lines[pos]!;
      const c = colonAt(text);
      if (c === -1) throw new Error(`YAML inválido (línea ${n}): se esperaba "clave: valor"`);
      const k = unquote(text.slice(0, c).trim());
      const rest = text.slice(c + 1).trim();
      pos++;
      if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") {
        const parts: string[] = [];
        while (pos < lines.length && lines[pos]!.indent > at) parts.push(lines[pos++]!.text);
        map[k] = parts.join(rest.startsWith("|") ? "\n" : " ");
      } else if (rest) map[k] = scalar(rest);
      else {
        // El valor está más indentado o es una lista "compacta" a la misma altura que la clave
        // ("packages:\n- a"), forma habitual en Podfile.lock y stack.yaml.lock.
        const next = lines[pos];
        const nested = next && (next.indent > at || (next.indent === at && /^-( |$)/.test(next.text)));
        map[k] = nested ? block(next.indent) : null;
      }
    }
    return map;
  }

  return lines.length ? block(lines[0]!.indent) : null;
}

export const yamlMap = (v: YamlValue | undefined): YamlMap =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};
export const yamlString = (v: YamlValue | undefined): string | undefined =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined;
