/**
 * A small, forgiving JSX/HTML element scanner for the critics (#455): finds opening tags, reads their attributes
 * (quoted strings, `{expressions}`, spreads), and the children up to the matching close. Not a parser: anything it
 * can't read (a spread, an expression child) is reported as unknown so critics skip it instead of guessing.
 */

import { addedLines } from "../guardrails/offSystem.js";

/** Elements that never have children in HTML (and are written self-closing in JSX). */
const VOID = new Set(["img", "input", "br", "hr", "meta", "link", "source", "area", "col", "embed", "track", "wbr"]);

export interface JsxElement {
  tag: string;
  /** Offset of `<`. */
  start: number;
  /** 1-based line of `<`. */
  line: number;
  /** 1-based line of the opening tag's closing `>`. */
  openEndLine: number;
  /** Attribute name → string value (quoted or `{"literal"}`), `{…}` for an expression, `true` for a bare attribute. */
  attrs: Map<string, string | true>;
  /** The tag spreads props (`{...rest}`): what it receives can't be read. */
  spread: boolean;
  selfClosing: boolean;
  /** Source between the opening and closing tag; undefined when self-closing or the close wasn't found. */
  children?: string;
}

/** Offset just past the balanced `{…}` that starts at `i`, skipping quoted strings. */
function skipBraces(text: string, i: number): number {
  let depth = 0;
  for (let k = i; k < text.length; k++) {
    const c = text[k]!;
    if (c === '"' || c === "'" || c === "`") {
      const close = text.indexOf(c, k + 1);
      if (close === -1) return text.length;
      k = close;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return k + 1;
    }
  }
  return text.length;
}

/** A `{"x"}` / `{'x'}` / `` {`x`} `` literal's text, else undefined. */
function literalOf(expr: string): string | undefined {
  const m = /^\{\s*(["'`])([^"'`]*)\1\s*\}$/.exec(expr);
  return m ? m[2] : undefined;
}

interface OpenTag {
  attrs: Map<string, string | true>;
  spread: boolean;
  selfClosing: boolean;
  /** Offset just past `>`. */
  end: number;
}

/** Read the attributes of the tag whose name ends at `i`, up to `>` or `/>`. */
function readOpenTag(text: string, i: number): OpenTag | undefined {
  const attrs = new Map<string, string | true>();
  let spread = false;
  let k = i;
  while (k < text.length) {
    const c = text[k]!;
    if (/\s/.test(c)) {
      k++;
      continue;
    }
    if (c === ">") return { attrs, spread, selfClosing: false, end: k + 1 };
    if (c === "/" && text[k + 1] === ">") return { attrs, spread, selfClosing: true, end: k + 2 };
    if (c === "{") {
      const end = skipBraces(text, k);
      if (/^\{\s*\.\.\./.test(text.slice(k, end))) spread = true;
      k = end;
      continue;
    }
    const name = /^[A-Za-z_:][\w:.-]*/.exec(text.slice(k, k + 200))?.[0];
    if (!name) return undefined;
    k += name.length;
    while (/\s/.test(text[k] ?? "")) k++;
    if (text[k] !== "=") {
      attrs.set(name, true);
      continue;
    }
    k++;
    while (/\s/.test(text[k] ?? "")) k++;
    const q = text[k];
    if (q === '"' || q === "'") {
      const close = text.indexOf(q, k + 1);
      if (close === -1) return undefined;
      attrs.set(name, text.slice(k + 1, close));
      k = close + 1;
    } else if (q === "{") {
      const end = skipBraces(text, k);
      const expr = text.slice(k, end);
      attrs.set(name, literalOf(expr) ?? expr);
      k = end;
    } else {
      const m = /^[^\s>]+/.exec(text.slice(k));
      if (!m) return undefined;
      attrs.set(name, m[0]);
      k += m[0].length;
    }
  }
  return undefined;
}

function lineAt(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Offset of the `</tag>` that closes the element whose opening tag ends at `from`, counting nested same tags. */
function findClose(text: string, tag: string, from: number): number | undefined {
  const re = new RegExp(`<(/?)${tag.replace(/\./g, "\\.")}(?=[\\s/>])`, "g");
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[1]) {
      depth--;
      if (depth === 0) return m.index;
    } else {
      const open = readOpenTag(text, m.index + m[0].length);
      if (open && !open.selfClosing) depth++;
    }
  }
  return undefined;
}

/** Every element whose tag matches `tags`, in source order. */
export function jsxElements(text: string, tags: (tag: string) => boolean): JsxElement[] {
  const line = lineAt(text);
  const out: JsxElement[] = [];
  const re = /<([A-Za-z][\w.]*)(?=[\s/>])/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const tag = m[1]!;
    if (!tags(tag)) continue;
    // A generic (`useState<Item>`, `Array<Row>`) isn't a tag: a tag never touches the identifier before it.
    if (/[\w$.]/.test(text[m.index - 1] ?? "")) continue;
    const open = readOpenTag(text, m.index + m[0].length);
    if (!open) continue;
    const selfClosing = open.selfClosing || VOID.has(tag);
    const el: JsxElement = {
      tag,
      start: m.index,
      line: line(m.index),
      openEndLine: line(open.end - 1),
      attrs: open.attrs,
      spread: open.spread,
      selfClosing,
    };
    if (!selfClosing) {
      const close = findClose(text, tag, open.end);
      if (close !== undefined) el.children = text.slice(open.end, close);
    }
    out.push(el);
  }
  return out;
}

/** What the children of an element say: their text, whether a nested element names it, and whether it can't be known. */
export interface ChildText {
  text: string;
  /** A nested element carries a name (`<svg aria-label>`, `<img alt="Delete">`, `title`). */
  named: boolean;
  /** An expression child (`{label}`): the name can't be read from source. */
  unknown: boolean;
}

const NAMING_ATTRS = ["aria-label", "aria-labelledby", "alt", "title"];

export function childText(children: string): ChildText {
  let text = "";
  let named = false;
  let unknown = false;
  let k = 0;
  while (k < children.length) {
    const c = children[k]!;
    if (c === "<" && /[A-Za-z/!]/.test(children[k + 1] ?? "")) {
      if (children.startsWith("<!--", k)) {
        const end = children.indexOf("-->", k);
        k = end === -1 ? children.length : end + 3;
        continue;
      }
      const name = /^<\/?([A-Za-z][\w.]*)/.exec(children.slice(k))?.[0];
      if (!name) {
        k++;
        continue;
      }
      const open = readOpenTag(children, k + name.length);
      if (!open) return { text, named, unknown: true };
      if (open.spread) unknown = true;
      for (const a of NAMING_ATTRS) {
        const v = open.attrs.get(a);
        if (typeof v === "string" && v.trim()) named = true;
      }
      k = open.end;
      continue;
    }
    if (c === "{") {
      const end = skipBraces(children, k);
      const expr = children.slice(k, end);
      const lit = literalOf(expr);
      if (lit !== undefined) text += lit;
      else if (!/^\{\s*\/\*[\s\S]*\*\/\s*\}$/.test(expr)) unknown = true;
      k = end;
      continue;
    }
    text += c;
    k++;
  }
  return {
    text: text
      .replace(/&nbsp;|&#160;/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    named,
    unknown,
  };
}

/** Files whose markup the critics read. */
export const MARKUP_FILE = /\.(tsx|jsx|html|vue|svelte)$/;
/** Tests and stories are not the app. */
export const TEST_FILE = /\.(test|spec|stories)\.[jt]sx?$|(^|\/)__(tests|stories|fixtures)__\//;

/** File → the 1-based lines the step added, for every changed file of the diff (forward-slash paths). */
export function addedLineSets(diff: { before: Readonly<Record<string, string>>; after: Readonly<Record<string, string>> }): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const raw of Object.keys(diff.after)) {
    const file = raw.replace(/\\/g, "/");
    const lines = addedLines(diff.before[raw] ?? diff.before[file], diff.after[raw] ?? "");
    if (lines.length) out.set(file, new Set(lines.map((l) => l.line)));
  }
  return out;
}

/** `src/A.tsx:12:5` → `{ file, line }`. */
export function parseSrc(src: string | undefined): { file: string; line: number } | undefined {
  const m = src ? /^(.*?):(\d+)(?::\d+)?$/.exec(src.trim()) : null;
  return m ? { file: m[1]!.replace(/\\/g, "/"), line: Number(m[2]) } : undefined;
}

/** The diff file `file` refers to (exact, or one is a path suffix of the other: absolute vs repo-relative). */
export function matchFile(files: Iterable<string>, file: string): string | undefined {
  for (const f of files) if (f === file || file.endsWith(`/${f}`) || f.endsWith(`/${file}`)) return f;
  return undefined;
}

/** Drafts (`inspa/drafts/`) may use off-system values: they are proposed tokens, shown as advice (docs/architecture.md › drafts). */
export function isDraftFile(file: string): boolean {
  return /(^|\/)inspa\/drafts\//.test(file);
}
