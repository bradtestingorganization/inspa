/**
 * Mark as intentional (#1376): record that an element's off-system value is on purpose, as an
 * inline `inspa-ignore-next-line <kind>` comment above the element in its source file
 * (`guardrails/rules.ts` has the format). One deterministic code edit, no agent.
 *
 *   markIntentional(code, "src/Header.tsx", { line: 8, column: 7 }, "spacing")
 *     `      <h1 style={{ padding: 13 }}>` gets `      {/* inspa-ignore-next-line spacing *\/}` above it
 *
 * - The comment takes the form its place needs: `{/* … *\/}` between JSX children, `/* … *\/`
 *   among a tag's attributes, `// …` in plain code (after `return (`, in a `.map(...)`).
 * - A second kind on the same element is added to the comment that is already there.
 * - **Refuse**: already marked (`unchanged`), a line inside a string or template (`cant-place`),
 *   a file under `node_modules` (`dependency`), an unknown kind (`invalid`).
 *
 * `intentionalAt` is the read side for the live page check: which kinds are marked at each
 * element (`file:line:col`).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts = require("typescript");
import { resolveInsideRoot } from "../context.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { applyRules, checkRulesFor, IGNORE_KINDS, IGNORE_NEXT_LINE, ignoredKindsAt, isIgnored, parseIgnores } from "../guardrails/rules.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { isDependencyFile } from "./set-attr.js";
import { findJsxElement } from "./text.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type MarkIntentionalRefusal = "not-found" | "invalid" | "unchanged" | "cant-place" | "dependency";

/** Thrown when the exception can't be written; `reason` says why. Nothing changes. */
export class MarkIntentionalError extends Error {
  readonly reason: MarkIntentionalRefusal;
  constructor(reason: MarkIntentionalRefusal, message: string) {
    super(message);
    this.name = "MarkIntentionalError";
    this.reason = reason;
  }
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

const parse = (file: string, code: string) => ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
const parseErrors = (sf: ts.SourceFile) => ((sf as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics ?? []).length;
const startOf = (n: ts.Node, sf: ts.SourceFile) => (n.kind === ts.SyntaxKind.JsxText ? n.pos : n.getStart(sf));

/** The deepest node whose text covers `pos`. */
function nodeAt(sf: ts.SourceFile, pos: number): ts.Node {
  let cur: ts.Node = sf;
  for (;;) {
    let next: ts.Node | undefined;
    ts.forEachChild(cur, (c) => {
      if (!next && startOf(c, sf) <= pos && pos < c.end) next = c;
    });
    if (!next) return cur;
    cur = next;
  }
}

/** A function, so loading this module does not load TypeScript (the packed app: slim-app.mjs). */
const textTokens = () => [
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.RegularExpressionLiteral,
];

type CommentForm = "jsx" | "block" | "line";

/** Which comment form is valid on a new line just above the line whose first token is at `pos`. */
function commentFormAt(sf: ts.SourceFile, pos: number): CommentForm | undefined {
  const deep = nodeAt(sf, pos);
  if (deep.kind === ts.SyntaxKind.JsxText) return "jsx";
  if (textTokens().includes(deep.kind) && startOf(deep, sf) < pos) return undefined;
  // The outermost node that starts exactly here, then what it sits in.
  let top = deep;
  while (top.parent && top.parent.kind !== ts.SyntaxKind.SourceFile && startOf(top.parent, sf) === pos) top = top.parent;
  const parent = top.parent;
  if (!parent) return "line";
  if (ts.isJsxElement(parent) || ts.isJsxFragment(parent)) {
    // A child (element, `{expression}`), or the parent's own closing tag: both are among the children.
    return top === (ts.isJsxElement(parent) ? parent.openingElement : parent.openingFragment) ? "line" : "jsx";
  }
  if (ts.isJsxAttributes(parent) || ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent) || ts.isJsxAttribute(parent)) return "block";
  return "line";
}

const commentText = (form: CommentForm, kinds: string) =>
  form === "jsx" ? `{/* ${IGNORE_NEXT_LINE} ${kinds} */}` : form === "block" ? `/* ${IGNORE_NEXT_LINE} ${kinds} */` : `// ${IGNORE_NEXT_LINE} ${kinds}`;

export interface MarkTarget {
  line: number;
  column: number;
}

export interface MarkedCode {
  code: string;
  /** The tag as written, e.g. `h1` or `Button`. */
  tag: string;
  /** Where the element starts now (a new comment line moves it down by one). */
  line: number;
  column: number;
  /** A new comment line, or the kind added to the comment already above the element. */
  how: "comment" | "kind";
}

/**
 * Mark `kind` findings on the element at `target` (1-based) as intentional and return the new
 * file text. Throws {@link MarkIntentionalError}.
 */
export function markIntentional(code: string, file: string, target: MarkTarget, kind: string): MarkedCode {
  if (!(IGNORE_KINDS as readonly string[]).includes(kind)) throw new MarkIntentionalError("invalid", `\`${kind}\` isn't a kind the design check knows.`);
  const sf = parse(file, code);
  const el = findJsxElement(sf, target.line, target.column);
  if (!el)
    throw new MarkIntentionalError(
      "not-found",
      `No element at ${file}:${target.line}:${target.column}; the code may have changed. Reload the app and try again.`,
    );
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = open.tagName.getText(sf);
  const start = sf.getLineAndCharacterOfPosition(el.getStart(sf));
  const line = start.line + 1;
  const column = start.character + 1;
  const directives = parseIgnores(code);
  if (isIgnored(directives, line, kind)) throw new MarkIntentionalError("unchanged", `<${tag}> is already marked as intentional for ${kind}.`);

  const eol = /\r\n/.test(code) ? "\r\n" : "\n";
  const lines = code.split(/\r?\n/);

  // A comment that already covers this element for other kinds: add this kind to it.
  const existing = directives.find((d) => d.kinds && line >= d.from && line <= d.to && (d.form === "line" || d.line === line - 1));
  if (existing) {
    const i = existing.line - 1;
    const last = existing.kinds![existing.kinds!.length - 1]!;
    const re = new RegExp(`(inspa-ignore-(?:next-line|line)[^\\n]*?\\b${last.replace(/-/g, "\\-")})(?![\\w-])`);
    const next = lines[i]!.replace(re, `$1 ${kind}`);
    if (next === lines[i]) throw new MarkIntentionalError("cant-place", `Couldn't add ${kind} to the comment above <${tag}>. Add it by hand.`);
    lines[i] = next;
    return verify(file, sf, lines.join(eol), { tag, line, column, how: "kind" }, kind);
  }

  const text = lines[line - 1] ?? "";
  const indent = /^\s*/.exec(text)![0];
  const lineStart = sf.getPositionOfLineAndCharacter(line - 1, indent.length);
  const form = commentFormAt(sf, lineStart);
  if (!form)
    throw new MarkIntentionalError(
      "cant-place",
      `<${tag}> is written inside a string, so a comment can't go above it. Add \`${IGNORE_NEXT_LINE} ${kind}\` in the code by hand.`,
    );
  lines.splice(line - 1, 0, indent + commentText(form, kind));
  return verify(file, sf, lines.join(eol), { tag, line: line + 1, column, how: "comment" }, kind);
}

/** The edit must leave the file parsing as before, with the element where we say and now covered. */
function verify(file: string, before: ts.SourceFile, code: string, out: Omit<MarkedCode, "code">, kind: string): MarkedCode {
  const after = parse(file, code);
  const el = findJsxElement(after, out.line, out.column);
  const tag = el ? (ts.isJsxElement(el) ? el.openingElement : el).tagName.getText(after) : undefined;
  if (parseErrors(after) > parseErrors(before) || tag !== out.tag || !isIgnored(parseIgnores(code), out.line, kind)) {
    throw new MarkIntentionalError(
      "cant-place",
      `Couldn't place a comment above <${out.tag}> safely. Add \`${IGNORE_NEXT_LINE} ${kind}\` in the code by hand.`,
    );
  }
  return { code, ...out };
}

// ---------------------------------------------------------------------------------------------
// On disk

export interface MarkIntentionalRequest {
  /** The element, `file:line:col` (its `data-inspa-src`). */
  target: string;
  kind: string;
}

export interface MarkIntentionalResult {
  /** Root-relative file that changed. */
  file: string;
  /** The element after the edit (`file:line:col`; a new comment line moves it down one). */
  src: string;
  tag: string;
  kind: string;
  how: MarkedCode["how"];
  files: string[];
  diff: FileDiff;
}

const KIND_WORDS: Record<string, string> = {
  color: "colour",
  spacing: "spacing",
  "font-size": "font size",
  radius: "radius",
  "rebuilt-component": "rebuilt component",
  "client-boundary": "client-only code",
};

/** The step's line in Changes: `Marked the off-system spacing on <h1> as intentional`. */
export function markIntentionalStepPrompt(r: Pick<MarkIntentionalResult, "tag" | "kind">): string {
  return `Marked the off-system ${KIND_WORDS[r.kind] ?? r.kind} on <${r.tag}> as intentional`;
}

/** Write the exception on disk. A refusal changes nothing. */
export async function markIntentionalOnDisk(root: string, req: MarkIntentionalRequest): Promise<MarkIntentionalResult> {
  let loc;
  try {
    loc = resolveSource(root, req.target);
  } catch (e) {
    throw new MarkIntentionalError("invalid", (e as Error).message);
  }
  if (isDependencyFile(loc.file)) throw new MarkIntentionalError("dependency", `This element comes from ${loc.file}; Inspa doesn't edit dependencies.`);
  let abs: string;
  try {
    abs = resolveInsideRoot(root, loc.file);
  } catch {
    throw new MarkIntentionalError("invalid", `${loc.file} is outside the project.`);
  }
  const code = await readResolved(loc).catch(() => {
    throw new MarkIntentionalError("not-found", `${loc.file} doesn't exist.`);
  });
  const marked = markIntentional(code, loc.file, { line: loc.line, column: loc.column ?? 1 }, req.kind);
  assertInDesignerScope(root, [abs]);
  commitSource(loc, marked.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-intentional-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, loc.file, Buffer.from(code), Buffer.from(marked.code));
  } catch {
    diff = { file: loc.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { file: loc.file, src: `${loc.file}:${marked.line}:${marked.column}`, tag: marked.tag, kind: req.kind, how: marked.how, files: [loc.file], diff };
}

/** At most this many elements are looked up in one call. */
export const MAX_INTENTIONAL_SRCS = 5000;

/** One off-system value the live screen check found: the element (`file:line:col`), the kind and the value on the page. */
export interface LiveValue {
  src: string;
  kind: string;
  value: string;
}

/** At most this many values are judged in one call. */
export const MAX_INTENTIONAL_VALUES = 5000;

/**
 * What is not a finding at each element (`file:line:col`), for the live screen check:
 * - a kind (`"spacing"`): an inline `inspa-ignore-*` comment marks it, or the team rules in
 *   `inspa.config.json` turn that kind `"off"` (#1496);
 * - `"*"`: every kind (a comment without kinds, or the file matches the team rules' `ignore`);
 * - `"<kind>=<value>"` for each of `values` the team rules' `allow` list covers, with the value
 *   exactly as it was sent.
 * Elements with nothing to say, unreadable files and bad locations are left out. The team rules
 * are judged by `applyRules`, the filter `inspa check` and the check on each change use.
 */
export async function intentionalAt(root: string, srcs: readonly string[], values: readonly LiveValue[] = []): Promise<Record<string, string[]>> {
  const files = new Map<string, ReturnType<typeof parseIgnores>>();
  const out: Record<string, string[]> = {};
  const located: { src: string; file: string; line: number }[] = [];
  for (const src of srcs.slice(0, MAX_INTENTIONAL_SRCS)) {
    let loc;
    try {
      loc = resolveSource(root, src);
    } catch {
      continue;
    }
    located.push({ src, file: loc.file, line: loc.line });
    let directives = files.get(loc.file);
    if (!directives) {
      try {
        directives = parseIgnores(await readResolved(loc));
      } catch {
        directives = [];
      }
      files.set(loc.file, directives);
    }
    const kinds = ignoredKindsAt(directives, loc.line);
    if (kinds.length) out[src] = kinds;
  }
  // Team rules: one probe per element and kind (no value), plus the values the page reported.
  const rules = checkRulesFor(root);
  if (!rules.file || rules.errors.length) return out;
  const place = new Map(located.map((l) => [l.src, l]));
  const probes = located.flatMap((l) => IGNORE_KINDS.map((kind) => ({ ...l, kind: kind as string, value: "", probe: true })));
  const asked = values.slice(0, MAX_INTENTIONAL_VALUES).flatMap((v) => {
    const l = place.get(v.src);
    return l ? [{ ...l, kind: v.kind, value: v.value, probe: false }] : [];
  });
  const add = (src: string, entry: string) => {
    const list = (out[src] ??= []);
    if (!list.includes("*") && !list.includes(entry)) list.push(entry);
  };
  const silenced = applyRules([...probes, ...asked], { contents: {}, rules }).silenced;
  const whole = new Map<string, number>();
  for (const f of silenced) if (f.probe) whole.set(f.src, (whole.get(f.src) ?? 0) + 1);
  for (const f of silenced) {
    if (whole.get(f.src) === IGNORE_KINDS.length) out[f.src] = ["*"];
    else if (f.probe) add(f.src, f.kind);
    else if (!out[f.src]?.includes(f.kind)) add(f.src, `${f.kind}=${f.value}`);
  }
  return out;
}
