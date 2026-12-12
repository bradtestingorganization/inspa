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

/** A visible line, or a run of unchanged lines hidden behind "expand". */
export type Row = { type: "line"; line: DiffLine } | { type: "gap"; id: number; lines: DiffLine[] };

/** Unchanged lines kept on each side of a change; longer runs collapse. */
export const CONTEXT_LINES = 3;

/**
 * Keep `context` unchanged lines next to each change and fold the rest into gaps
 * (a gap of a single line is just shown). `expanded` holds gap ids to show in full.
 */
export function collapseContext(lines: DiffLine[], context = CONTEXT_LINES, expanded: ReadonlySet<number> = new Set()): Row[] {
  const changed = lines.map((l, i) => (l.kind === "ctx" ? -1 : i)).filter((i) => i >= 0);
  const near = (i: number) => changed.some((c) => Math.abs(c - i) <= context);
  const rows: Row[] = [];
  let hidden: DiffLine[] = [];
  let gapId = 0;
  const flush = () => {
    if (hidden.length === 0) return;
    const id = gapId++;
    if (hidden.length === 1 || expanded.has(id)) for (const line of hidden) rows.push({ type: "line", line });
    else rows.push({ type: "gap", id, lines: hidden });
    hidden = [];
  };
  lines.forEach((line, i) => {
    if (line.kind === "ctx" && !near(i)) hidden.push(line);
    else {
      flush();
      rows.push({ type: "line", line });
    }
  });
  flush();
  return rows;
}

/** One row of the split view: old on the left, new on the right (either may be empty). */
export interface SplitPair {
  left?: DiffLine;
  right?: DiffLine;
}

/** Pair each run of removed lines with the added lines that follow it, row by row. */
export function splitPairs(lines: DiffLine[]): SplitPair[] {
  const out: SplitPair[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
      const p: SplitPair = {};
      if (dels[i]) p.left = dels[i];
      if (adds[i]) p.right = adds[i];
      out.push(p);
    }
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    if (l.kind === "del") {
      if (adds.length) flush();
      dels.push(l);
    } else if (l.kind === "add") adds.push(l);
    else {
      flush();
      out.push({ left: l, right: l });
    }
  }
  flush();
  return out;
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

/** One file of a step's change: its hunks and how many lines it added and removed. */
export interface FileChange {
  file: string;
  hunks: Hunk[];
  added: number;
  removed: number;
}

/**
 * A step's change as the host sends it (`stepDiff`: each file's unified diff after a `# <file>` line) split into
 * files (#880). Text before the first `# ` line is one unnamed file.
 */
export function fileChanges(text: string): FileChange[] {
  const out: FileChange[] = [];
  let file = "";
  let body: string[] = [];
  const flush = () => {
    const hunks = parseHunks(body.join("\n"));
    if (hunks.length) {
      const lines = hunks.flatMap((h) => h.lines);
      out.push({ file, hunks, added: lines.filter((l) => l.kind === "add").length, removed: lines.filter((l) => l.kind === "del").length });
    }
    body = [];
  };
  for (const raw of text.split("\n")) {
    if (raw.startsWith("# ")) {
      flush();
      file = raw.slice(2).trim();
    } else body.push(raw);
  }
  flush();
  return out;
}

/** What a finding needs to sit in the code: where it is, and what it says (`@inspa/protocol`'s CheckFinding). */
export interface LineFinding {
  message: string;
  file?: string;
  line?: number;
  blocking: boolean;
  /** The critic that found it; absent for inspa's own checks. */
  by?: string;
}

const normPath = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");

/**
 * One file's check findings (#880, editor 1's DiffViewer #117): `under` keys the findings that flag one of the file's
 * added lines by that line's new number, so the view draws them right under it; `unplaced` are the file's other
 * findings (a line the step didn't add, or no line), shown above the file's lines. Paths compare with forward slashes
 * and no `./`; a finding with no file is not the code view's.
 */
export function placeFindings<F extends LineFinding>(f: FileChange, findings: readonly F[] | undefined): { under: Map<number, F[]>; unplaced: F[] } {
  const under = new Map<number, F[]>();
  const unplaced: F[] = [];
  if (!f.file) return { under, unplaced };
  const added = new Set<number>();
  for (const h of f.hunks) for (const l of h.lines) if (l.kind === "add" && l.newNo !== undefined) added.add(l.newNo);
  const file = normPath(f.file);
  for (const x of findings ?? []) {
    if (!x.file || normPath(x.file) !== file) continue;
    if (x.line !== undefined && added.has(x.line)) under.set(x.line, [...(under.get(x.line) ?? []), x]);
    else unplaced.push(x);
  }
  return { under, unplaced };
}
