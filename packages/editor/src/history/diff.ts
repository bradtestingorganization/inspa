/**
 * Pure logic behind History's code view, ported from editor 1's diff viewer (#213, #880):
 * parse unified-diff hunks into numbered lines, collapse long runs of unchanged context,
 * pair lines for the split view, and a tiny line tokenizer for syntax highlighting
 * (tsx/ts/js/css/json).
 *
 * No dependencies: the tokenizer is a handful of regexes (~3 KB minified). It works one
 * line at a time, so a multi-line block comment is only coloured on its `/*` and `*\/` lines.
 */
export type DiffLineKind = "add" | "del" | "ctx";

export interface DiffLine {
  kind: DiffLineKind;
  /** The line's text without its `+`/`-`/` ` prefix. */
  text: string;
  /** 1-based line number in the old file (context and removed lines). */
  oldNo?: number;
  /** 1-based line number in the new file (context and added lines). */
  newNo?: number;
}

export interface Hunk {
  /** The `@@ -a,b +c,d @@ …` header as written. */
  header: string;
  lines: DiffLine[];
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Split a unified diff (from the first `@@`) into hunks with old/new line numbers. */
export function parseHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of diff.replace(/\n$/, "").split("\n")) {
    const m = HUNK_RE.exec(raw);
    if (m) {
      cur = { header: raw, lines: [] };
      hunks.push(cur);
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith("\\")) continue; // "\ No newline at end of file"
    if (raw.startsWith("+")) cur.lines.push({ kind: "add", text: raw.slice(1), newNo: newNo++ });
    else if (raw.startsWith("-")) cur.lines.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++ });
    else if (raw.startsWith(" ") || raw === "") {
      // A bare empty line is an empty context line (some tools strip the leading space).
      cur.lines.push({
        kind: "ctx",
        text: raw.slice(1),
        oldNo: oldNo++,
        newNo: newNo++,
      });
    }
  }
  return hunks;
}

// --- syntax highlighting ---------------------------------------------------

export type Lang = "ts" | "css" | "json" | null;
export type TokenKind = "comment" | "string" | "keyword" | "number" | "tag" | "attr" | "prop" | "punct" | "text";
export interface Token {
  kind: TokenKind;
  text: string;
}

/** The highlighter for a path, by extension; null = plain text. */
export function langFor(file: string): Lang {
  const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase();
  if (!ext) return null;
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"].includes(ext)) return "ts";
  if (["css", "scss", "less"].includes(ext)) return "css";
  if (ext === "json") return "json";
  return null;
}

const TS_KEYWORDS = new Set(
  (
    "as async await break case catch class const continue default delete do else enum export extends false finally for " +
    "from function if implements import in instanceof interface let new null of return satisfies static super switch " +
    "this throw true try type typeof undefined var void while yield"
  ).split(" "),
);

type Rule = [RegExp, TokenKind | ((m: string) => TokenKind)];

const TS_RULES: Rule[] = [
  [/\/\/.*/y, "comment"],
  [/\/\*.*?(\*\/|$)/y, "comment"],
  [/^\s*\*.*/y, "comment"], // continuation of a block comment
  [/`(?:[^`\\]|\\.)*`?|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?/y, "string"],
  [/<\/?[A-Za-z][\w.:-]*/y, (m) => (m.length > 1 ? "tag" : "punct")],
  [/\b\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?n?\b|\b0x[\da-f]+\b/iy, "number"],
  [/[A-Za-z_$][\w$-]*(?==[{"'])/y, "attr"], // JSX attribute: className="…" / onClick={…}
  [/[A-Za-z_$][\w$]*/y, (m) => (TS_KEYWORDS.has(m) ? "keyword" : "text")],
  [/[{}()[\];,.<>/=+\-*!?:&|%^~]+/y, "punct"],
];

const CSS_RULES: Rule[] = [
  [/\/\*.*?(\*\/|$)/y, "comment"],
  [/"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?/y, "string"],
  [/@[\w-]+/y, "keyword"],
  [/--?[A-Za-z_][\w-]*(?=\s*:)|[A-Za-z][\w-]*(?=\s*:(?!:))/y, "prop"],
  [/#[\da-f]{3,8}\b/iy, "number"],
  [/-?\d*\.?\d+(?:%|[a-z]+)?/iy, "number"],
  [/[A-Za-z_-][\w-]*/y, "text"],
  [/[{}();:,>+~*.[\]=]+/y, "punct"],
];

const JSON_RULES: Rule[] = [
  [/"(?:[^"\\]|\\.)*"?(?=\s*:)/y, "prop"],
  [/"(?:[^"\\]|\\.)*"?/y, "string"],
  [/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/iy, "number"],
  [/\b(?:true|false|null)\b/y, "keyword"],
  [/[{}[\]:,]+/y, "punct"],
];

const RULES: Record<Exclude<Lang, null>, Rule[]> = {
  ts: TS_RULES,
  css: CSS_RULES,
  json: JSON_RULES,
};

/** Tokens for one line; concatenating their text gives the line back exactly. */
export function tokenize(line: string, lang: Lang): Token[] {
  if (!lang || line === "") return line === "" ? [] : [{ kind: "text", text: line }];
  const rules = RULES[lang];
  const out: Token[] = [];
  const push = (kind: TokenKind, text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  outer: while (i < line.length) {
    for (const [re, kind] of rules) {
      re.lastIndex = i;
      const m = re.exec(line);
      if (m && m[0].length > 0) {
        push(typeof kind === "function" ? kind(m[0]) : kind, m[0]);
        i += m[0].length;
        continue outer;
      }
    }
    push("text", line[i]!);
    i++;
  }
  return out;
}
