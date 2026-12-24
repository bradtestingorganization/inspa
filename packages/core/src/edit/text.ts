/**
 * Inline text editing (#236): read and rewrite the static text of one JSX element,
 * found by the `data-inspa-src` location the Vite plugin stamps on it. No agent:
 * the edit is a deterministic, formatting-preserving splice of the source file.
 *
 *   readJsxText(code, "src/App.tsx", 12, 5)
 *     → { editable: true, text: "Invoices", ... }                    // <h1>Invoices</h1>
 *     → { editable: false, reason: "expression", expr: "title" }     // <h1>{title}</h1>
 *   rewriteJsxText(code, "src/App.tsx", 12, 5, "Bills") → the new file text
 *
 * Only an element whose meaningful children are exactly one JSX text run, or one
 * string literal in braces (`{"Save"}`), is editable. Whitespace-only text between
 * tags and `{/* comments *\/}` are ignored. Text from props, variables or other
 * expressions, nested elements, and empty elements are refused with a reason, so
 * the UI can point the designer at the prompt instead.
 *
 * The rewrite replaces only the visible part of the text run: the whitespace and
 * line breaks around it, the tags, and the rest of the file are kept byte for byte.
 * The new text is escaped for JSX (`{`, `}`, `<`, `>` and entity-like `&`), and a
 * string literal keeps its quote style.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts = require("typescript");
import { buildFileDiff, type FileDiff } from "./diff.js";
import { diskProject, traceElementText, writeLiteral, type TextHit, type TextSource, type TextSourceKind, type TextProject } from "./text-trace.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { type ResolvedSource, commitSource, readResolved, resolveProjectFile, resolveSource } from "../source-resolve.js";

export type TextRefusal = "expression" | "mixed" | "empty" | "not-found" | "untraced" | "ambiguous";

export type JsxTextInfo =
  | {
      editable: true;
      /** The text as it renders (entities decoded, JSX whitespace rules applied). */
      text: string;
      /** `jsx-text` (`<h1>Hi</h1>`) or `string-literal` (`<h1>{"Hi"}</h1>`). */
      form: "jsx-text" | "string-literal";
      /** 1-based line of the text itself. */
      line: number;
      /** Where the text lives (#337): set by {@link inspectText}. */
      kind?: TextSourceKind;
      /** `file:line[:col]` of the literal that will change. */
      at?: string;
      /** The file of that literal. */
      file?: string;
      /** How the tracer got there: `<PageHeader title>`, `STATUS_LABEL`, `customer`. */
      via?: string;
    }
  | {
      editable: false;
      reason: TextRefusal;
      /** For `expression`: the source of the first expression child, e.g. `invoice.title`. */
      expr?: string;
      /** A one-line explanation for the designer. */
      message: string;
      /** `untraced` / `ambiguous` (#337): no single literal, so the agent makes the change. */
      agent?: true;
      /** For `ambiguous`: the literals that all render this text. */
      candidates?: TextSource[];
    };

/** Thrown by {@link rewriteJsxText} / {@link editJsxText} when the text can't be edited in place. */
export class TextEditError extends Error {
  readonly reason: TextRefusal | "unchanged" | "stale";
  readonly expr?: string;
  constructor(reason: TextEditError["reason"], message: string, expr?: string) {
    super(message);
    this.name = "TextEditError";
    this.reason = reason;
    if (expr !== undefined) this.expr = expr;
  }
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  if (/\.jsx$/i.test(file)) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JSX; // .js files may contain JSX too
}

/** The JSX element (or self-closing element) whose opening `<` is at line:column (1-based). */
/** @internal Shared with the props editor (#212). */
export function findJsxElement(sf: ts.SourceFile, line: number, column: number): ts.JsxElement | ts.JsxSelfClosingElement | undefined {
  let pos: number;
  try {
    pos = sf.getPositionOfLineAndCharacter(line - 1, column - 1);
  } catch {
    return undefined;
  }
  let found: ts.JsxElement | ts.JsxSelfClosingElement | undefined;
  let lineMatch: ts.JsxElement | ts.JsxSelfClosingElement | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const start = node.getStart(sf);
      if (start === pos) {
        found = node;
        return;
      }
      // Fallback for a stamp without a column: the first element starting on that line.
      if (!lineMatch && sf.getLineAndCharacterOfPosition(start).line === line - 1) lineMatch = node;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found ?? (column <= 1 ? lineMatch : undefined);
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  middot: "·",
  bull: "•",
  times: "×",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  deg: "°",
  larr: "←",
  rarr: "→",
};

/** Decode the HTML entities JSX text allows (`&amp;`, `&#169;`, `&#xA9;`, common named ones). */
export function decodeJsxEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[body.toLowerCase()] ?? m;
  });
}

/** How JSX renders a text run: lines trimmed, lines with only whitespace dropped, joined by spaces. */
export function renderedJsxText(raw: string): string {
  const lines = raw.split(/\r\n|\r|\n/);
  if (lines.length === 1) return decodeJsxEntities(raw);
  const out: string[] = [];
  lines.forEach((l, i) => {
    let s = l.replace(/\t/g, " ");
    if (i > 0) s = s.replace(/^[ ]+/, "");
    if (i < lines.length - 1) s = s.replace(/[ ]+$/, "");
    if (s) out.push(s);
  });
  return decodeJsxEntities(out.join(" "));
}

/** Escape text for a JSX text run. */
export function escapeJsxText(text: string): string {
  return text
    .replace(/&(?=#x[0-9a-f]+;|#\d+;|[a-z][a-z0-9]*;)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\u00a0/g, "&nbsp;")
    .replace(/[{}]/g, (c) => `{${JSON.stringify(c)}}`);
}

function quoteLike(original: string, text: string): string {
  const q = original[0];
  if (q === "'") return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
  if (q === "`") return `\`${text.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")}\``;
  return JSON.stringify(text);
}

type Target = { kind: "jsx-text"; node: ts.JsxText } | { kind: "string-literal"; node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral };

function locate(
  code: string,
  file: string,
  line: number,
  column: number,
): { sf: ts.SourceFile; target?: Target; refusal?: Extract<JsxTextInfo, { editable: false }> } {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  const refuse = (reason: TextRefusal, message: string, expr?: string) => ({
    sf,
    refusal: { editable: false as const, reason, message, ...(expr !== undefined ? { expr } : {}) },
  });
  if (!el) return refuse("not-found", `No JSX element starts at ${file}:${line}:${column}; the file may have changed. Reload the app and try again.`);
  if (ts.isJsxSelfClosingElement(el)) return refuse("empty", "This element has no text in its source.");
  const meaningful: Target[] = [];
  let expr: string | undefined;
  let nested = false;
  for (const child of el.children) {
    if (ts.isJsxText(child)) {
      if (!child.containsOnlyTriviaWhiteSpaces) meaningful.push({ kind: "jsx-text", node: child });
    } else if (ts.isJsxExpression(child)) {
      const e = child.expression;
      if (!e) continue; // {/* comment */}
      if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) meaningful.push({ kind: "string-literal", node: e });
      else expr ??= e.getText(sf);
    } else nested = true;
  }
  if (expr !== undefined) {
    return refuse("expression", `This text comes from code ({${expr}}); use the prompt.`, expr);
  }
  if (nested) return refuse("mixed", "This element mixes text with other elements; select the text's own element or use the prompt.");
  if (meaningful.length === 0) return refuse("empty", "This element has no text in its source.");
  if (meaningful.length > 1) return refuse("mixed", "This text is split into several parts in the source; use the prompt.");
  return { sf, target: meaningful[0]! };
}

function textOf(t: Target): string {
  return t.kind === "jsx-text" ? renderedJsxText(t.node.text) : t.node.text;
}

/** What the element at `file:line:column` shows as text, and whether it can be edited in place. */
export function readJsxText(code: string, file: string, line: number, column = 1): JsxTextInfo {
  const { sf, target, refusal } = locate(code, file, line, column);
  if (!target) return refusal!;
  return {
    editable: true,
    text: textOf(target),
    form: target.kind,
    line: sf.getLineAndCharacterOfPosition(target.node.getStart(sf)).line + 1,
  };
}

/**
 * Warm the parser for the first text lookup (#1285). The first `readJsxText` of a process pays for compiling
 * TypeScript's scanner and JSX parser; a server calls this once it is up (off the request path), so a designer's
 * first double-click does not. Parses a small TSX snippet that exercises the same paths; never throws.
 */
export function warmTextParser(): void {
  try {
    readJsxText('export function A() {\n  return <h1 className="x">{"Hi"} &amp; there</h1>;\n}\n', "warm.tsx", 2, 10);
    readJsxText("export const B = () => <p>\n  Hello\n</p>;\n", "warm.jsx", 1, 24);
  } catch {
    /* warming is best effort */
  }
}

/** Collapse whitespace the way the DOM shows it, for comparing with what the designer saw. */
export function normalizeText(s: string): string {
  return s.replace(/[\s\u00a0]+/g, " ").trim();
}

/**
 * Replace the text of the element at `file:line:column` with `text` and return the
 * new file contents. Throws {@link TextEditError} when the text isn't static, or when
 * `text` is empty or unchanged.
 */
export function rewriteJsxText(code: string, file: string, line: number, column: number, text: string): string {
  const { sf, target, refusal } = locate(code, file, line, column);
  if (!target) throw new TextEditError(refusal!.reason, refusal!.message, refusal!.expr);
  // One line: Enter commits in the UI, and JSX would fold a newline into a space anyway.
  const next = text.replace(/\r\n|\r|\n/g, " ").trim();
  if (!next) throw new TextEditError("empty", "The new text is empty; delete the element with the prompt instead.");
  if (normalizeText(next) === normalizeText(textOf(target))) throw new TextEditError("unchanged", "The text didn't change.");
  if (target.kind === "string-literal") {
    const start = target.node.getStart(sf);
    const original = code.slice(start, target.node.end);
    return code.slice(0, start) + quoteLike(original, next) + code.slice(target.node.end);
  }
  // Keep the whitespace (and line breaks) around the visible text exactly as written.
  const start = target.node.getStart(sf, false);
  const raw = code.slice(start, target.node.end);
  const lead = /^\s*/.exec(raw)![0].length;
  const trail = /\s*$/.exec(raw)![0].length;
  return code.slice(0, start + lead) + escapeJsxText(next) + code.slice(target.node.end - trail);
}

export interface TextEditResult {
  /** Repo-root-relative file that changed (forward slashes). */
  file: string;
  /** The `src` location that was edited (the element's own, or its usage's). */
  src: string;
  before: string;
  after: string;
  /** The text as it rendered before, and the new text (as written, trimmed). */
  oldText: string;
  text: string;
  /** The change as a unified diff, like an agent edit's `diffs` entry. */
  diff: FileDiff;
}

/** Parse `src` (`file:line[:col]`) and read the file under `root`. */
async function load(root: string, src: string) {
  const loc = resolveSource(root, src);
  const abs = loc.abs;
  const code = await readResolved(loc);
  return { loc, abs, code };
}

/** What {@link inspectText} answers: the text info plus the `src` it was read at. */
export type TextInspection = JsxTextInfo & { src: string };

/** The static-text path (#236): the element's own JSX text, or its usage call site's. */
async function staticText(root: string, src: string, usage?: string): Promise<{ hit?: Extract<TextInspection, { editable: true }>; first: TextInspection }> {
  let first: TextInspection | undefined;
  for (const where of usage ? [src, usage] : [src]) {
    try {
      const { loc, code } = await load(root, where);
      const info = readJsxText(code, loc.file, loc.line, loc.column ?? 1);
      if (info.editable) {
        const hit: Extract<TextInspection, { editable: true }> = {
          ...info,
          src: where,
          kind: where === src ? "jsx-text" : "prop",
          file: loc.file,
          at: `${loc.file}:${info.line}`,
          ...(where === src ? {} : { via: "children" }),
        };
        return { hit, first: first ?? hit };
      }
      first ??= { ...info, src: where };
    } catch (e) {
      first ??= { editable: false, reason: "not-found", message: (e as Error).message, src: where };
    }
  }
  return { first: first! };
}

/** The text tracer (#337) for an element whose text is an expression: its own src, then its usage. */
function traced(root: string, project: TextProject, src: string, usage: string | undefined, text: string): { info: TextInspection; hit?: TextHit } | undefined {
  let first: TextInspection | undefined;
  const locate = (where: string) => {
    try {
      return resolveSource(root, where);
    } catch {
      return undefined;
    }
  };
  const used = usage ? locate(usage) : undefined;
  for (const where of usage ? [src, usage] : [src]) {
    const loc = where === usage ? used : locate(where);
    if (!loc) continue;
    const t = traceElementText(project, loc, text, where === src ? used : undefined);
    if (!t) continue;
    if (t.found) {
      const s = t.source;
      return {
        info: {
          editable: true,
          text: s.text,
          form: s.kind === "jsx-text" ? "jsx-text" : "string-literal",
          line: s.line,
          src: where,
          kind: s.kind,
          at: s.at,
          file: s.file,
          ...(s.via ? { via: s.via } : {}),
        },
        hit: t.hits![0]!,
      };
    }
    first ??= {
      editable: false,
      reason: t.reason,
      expr: t.expr,
      message: t.message,
      agent: true,
      ...(t.candidates.length ? { candidates: t.candidates } : {}),
      src: where,
    };
  }
  return first ? { info: first } : undefined;
}

/**
 * Where the text lives: the element's own `src`, or (when that text comes from a prop
 * such as `{children}` and the element is a composite's root) its `usage` call site,
 * e.g. `<Button>Save</Button>`.
 *
 * With `text` (what the element renders), text that comes from an expression is traced to
 * its source literal (#337): a prop at a call site, a constant or label map, seed data, or a
 * translation's string in a locale file (#1005, `kind: "locale"`, the key in `via`).
 * No single literal is `untraced` / `ambiguous` with `agent: true`, so the UI hands the
 * change to the agent. Without `text`, an expression is refused as before (`expression`).
 */
export async function inspectText(root: string, src: string, usage?: string, text?: string, project?: TextProject): Promise<TextInspection> {
  const { hit, first } = await staticText(root, src, usage);
  if (hit) return hit;
  if (text === undefined || !normalizeText(text) || first.editable || (first.reason !== "expression" && first.reason !== "mixed")) return first;
  const t = traced(root, project ?? diskProject(root), src, usage, text);
  return t?.info ?? first;
}

/**
 * Rewrite the text of the element at `src` (or its `usage`, see {@link inspectText}) on
 * disk. With `expect`, refuses (`stale`) unless the source text still matches what the
 * designer saw, so it never edits the wrong thing after an unnoticed change.
 *
 * Text from an expression (#337) needs `expect` (the rendered text to trace) and is
 * written at the traced literal; with `at` (from {@link inspectText}) the literal must be
 * the same one the designer was shown, or the edit is `stale`.
 */
export async function editJsxText(root: string, opts: { src: string; usage?: string; text: string; expect?: string; at?: string }): Promise<TextEditResult> {
  const { hit: fixed, first } = await staticText(root, opts.src, opts.usage);
  let file: string;
  let abs: string;
  let code: string;
  /** The file that is written: the element's own, or the one its text was traced to. */
  let written: ResolvedSource;
  let after: string;
  let oldText: string;
  let src: string;
  if (fixed) {
    if (opts.expect !== undefined && normalizeText(opts.expect) !== normalizeText(fixed.text)) {
      throw new TextEditError("stale", "The text in the source no longer matches the page; reload the app and try again.");
    }
    if (opts.at !== undefined && opts.at !== fixed.at) {
      throw new TextEditError("stale", "Where this text lives changed; reload the app and try again.");
    }
    const loaded = await load(root, fixed.src);
    ({ abs, code } = loaded);
    written = loaded.loc;
    file = loaded.loc.file;
    after = rewriteJsxText(code, file, loaded.loc.line, loaded.loc.column ?? 1, opts.text);
    oldText = fixed.text;
    src = fixed.src;
  } else {
    if (first.editable) throw new Error("unreachable");
    const canTrace = opts.expect !== undefined && !!normalizeText(opts.expect) && (first.reason === "expression" || first.reason === "mixed");
    const t = canTrace ? traced(root, diskProject(root), opts.src, opts.usage, opts.expect!) : undefined;
    if (!t || !t.hit) {
      const info = t?.info ?? first;
      if (info.editable) throw new Error("unreachable");
      throw new TextEditError(info.reason, info.message, info.expr);
    }
    const { hit } = t;
    if (opts.at !== undefined && opts.at !== hit.source.at) {
      throw new TextEditError("stale", "Where this text lives changed; reload the app and try again.");
    }
    file = hit.source.file;
    written = resolveProjectFile(root, file);
    abs = written.abs;
    code = await readResolved(written);
    if (code !== hit.sf.text) throw new TextEditError("stale", "The file changed while editing; reload the app and try again.");
    const next = opts.text.replace(/\r\n|\r|\n/g, " ").trim();
    if (!next) throw new TextEditError("empty", "The new text is empty; delete the element with the prompt instead.");
    if (normalizeText(next) === hit.source.text) throw new TextEditError("unchanged", "The text didn't change.");
    const node = hit.node;
    const start = node.getStart(hit.sf);
    if (ts.isJsxText(node)) {
      const raw = code.slice(start, node.end);
      const lead = /^\s*/.exec(raw)![0].length;
      const trail = /\s*$/.exec(raw)![0].length;
      after = code.slice(0, start + lead) + escapeJsxText(next) + code.slice(node.end - trail);
    } else {
      after = code.slice(0, start) + writeLiteral(hit.sf, node, next) + code.slice(node.end);
    }
    oldText = hit.source.text;
    src = t.info.src;
  }
  assertInDesignerScope(root, [abs]);
  commitSource(written, after, true);
  const dir = await mkdtemp(join(tmpdir(), "inspa-text-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, file, Buffer.from(code), Buffer.from(after));
  } catch {
    diff = { file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  const text = opts.text.replace(/\s+/g, " ").trim();
  return { file, src, before: code, after, oldText, text, diff };
}
