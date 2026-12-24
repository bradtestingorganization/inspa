/**
 * Find and replace text (#402): every match of a word in the app's **visible copy**, and a
 * deterministic rewrite of the ones the designer keeps ticked. No agent.
 *
 * Visible copy is what the text tracer (#337) can reach from what the app renders:
 *
 *   - JSX text (`<h1>Invoices</h1>`) and string children (`{"Save"}`, `{paid ? "Paid" : "Due"}`);
 *   - string props that render: `title`, `label`, `placeholder`, `aria-label`, `alt`, … on any
 *     element, and any prop a component renders (`{title}` in `PageHeader` → `<PageHeader title="…">`);
 *   - constants and label maps a rendered expression reads (`{HEADING}`, `{STATUS_LABEL[s]}`), also
 *     through imports, and seed data (`{inv.customer}` → every `customer: "…"`).
 *
 * The start points are found here (one pass over each file's JSX), and everything they lead to is
 * followed by the same {@link TextTracer} inline text editing uses, in "collect every literal" mode.
 * Identifiers, imports, class names, CSS and comments are never literals the tracer reaches, so
 * they are never matched.
 *
 *   findTextMatches(project, "Invoice", { wholeWord: true })  → { matches: [{ id, file, line, … }] }
 *   planReplaceText(project, { find, replace, ids })          → { files: [{ file, before, after }] }
 *   replaceTextOnDisk(root, { find, replace, ids })           → writes them, with diffs
 *
 * Pure and synchronous over a {@link TextProject} except the last, so it is unit tested on
 * in-memory files.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts = require("typescript");
import { writeFileAtomic } from "../atomic-write.js";
import { resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { escapeJsxText, renderedJsxText } from "./text.js";
import { diskProject, literalText, TextTracer, writeLiteral, type TextHit, type TextProject, type TextSourceKind } from "./text-trace.js";
import { assertInDesignerScope } from "../designer-scope.js";

export interface ReplaceTextOptions {
  /** Default false: `invoice` finds `Invoice`. */
  matchCase?: boolean;
  /** Default false: when true, `Invoice` doesn't match inside `Invoices`. */
  wholeWord?: boolean;
}

/** One occurrence of the search text in one literal. */
export interface TextMatch {
  /** `file:line:col#n`: the literal and which occurrence in it (0-based). Send these back to apply. */
  id: string;
  /** Repo-root-relative file (forward slashes). */
  file: string;
  /** 1-based line and column of the literal. */
  line: number;
  column: number;
  /** `file:line:col` of the literal. */
  at: string;
  kind: TextSourceKind;
  /** How the tracer got there: `<PageHeader title>`, `STATUS_LABEL`, `customer`. */
  via?: string;
  /** The literal's whole value as it renders. */
  text: string;
  /** The match inside `text`. */
  index: number;
  length: number;
  /** Surrounding text for the row: `…before`, the match, `after…`. */
  before: string;
  match: string;
  after: string;
  /** An element that renders this text (`file:line:col`, its `data-inspa-src`), to outline on the canvas. */
  src?: string;
}

export interface TextMatches {
  matches: TextMatch[];
  /** More than {@link MAX_MATCHES}: only the first are listed. */
  truncated: boolean;
}

export const MAX_MATCHES = 500;
const CONTEXT = 32;

/** Intrinsic-element attributes whose value the browser shows (or reads aloud). */
const VISIBLE_ATTRS = new Set([
  "title",
  "placeholder",
  "alt",
  "label",
  "summary",
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
]);
/** Component props that are copy by name (the tracer finds the rest from what the component renders). */
const VISIBLE_PROP_RE =
  /^(title|label|placeholder|alt|caption|heading|subheading|subtitle|description|text|message|hint|tooltip|cta|aria-[a-z]+)$|(Title|Label|Text|Message|Heading|Placeholder|Description|Caption|Hint|Tooltip)$/;

/** Thrown by {@link planReplaceText} when nothing can be applied. */
export class ReplaceTextError extends Error {
  readonly reason: "invalid" | "no-matches" | "stale";
  constructor(reason: ReplaceTextError["reason"], message: string) {
    super(message);
    this.name = "ReplaceTextError";
    this.reason = reason;
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The search as a global regex (whole word = no letter, digit or `_` on either side). */
export function searchRegExp(find: string, opts: ReplaceTextOptions = {}): RegExp {
  const body = escapeRegExp(find);
  const src = opts.wholeWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body;
  return new RegExp(src, `gu${opts.matchCase ? "" : "i"}`);
}

function occurrences(text: string, re: RegExp): Array<{ index: number; length: number }> {
  const out: Array<{ index: number; length: number }> = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!m[0].length) {
      re.lastIndex++;
      continue;
    }
    out.push({ index: m.index, length: m[0].length });
  }
  return out;
}

/** The element a node sits in, as its `data-inspa-src` (`file:line:col`). */
function elementSrc(file: string, sf: ts.SourceFile, node: ts.Node): string | undefined {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const lc = sf.getLineAndCharacterOfPosition(n.getStart(sf));
      return `${file}:${lc.line + 1}:${lc.character + 1}`;
    }
    if (ts.isJsxFragment(n) || ts.isFunctionLike(n) || ts.isSourceFile(n)) return undefined;
  }
  return undefined;
}

interface Collected {
  hit: TextHit;
  src?: string;
}

/** Every literal of visible copy in the project, each with an element that renders it. */
function collect(project: TextProject): Collected[] {
  const t = new TextTracer(project, null);
  const srcOf = new Map<TextHit, string | undefined>();
  const record = (src: string | undefined, run: () => void) => {
    const before = t.hits.length;
    run();
    for (const h of t.hits.slice(before)) srcOf.set(h, src);
  };
  for (const file of project.files()) {
    const sf = t.parse(file);
    if (!sf || !/<[A-Za-z>]/.test(sf.text)) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node) && !node.containsOnlyTriviaWhiteSpaces) {
        record(elementSrc(file, sf, node), () => t.literal(sf, node, 0, undefined, "jsx-text"));
      } else if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
        const e = node.expression;
        record(elementSrc(file, sf, node), () => t.expr(sf, e, 0, 0));
      } else if (ts.isJsxAttribute(node) && node.initializer) {
        const name = node.name.getText(sf);
        const tag = node.parent.parent.tagName.getText(sf);
        const intrinsic = /^[a-z]/.test(tag) && !tag.includes(".");
        if (intrinsic ? VISIBLE_ATTRS.has(name) : VISIBLE_PROP_RE.test(name)) {
          const init = node.initializer;
          const src = elementSrc(file, sf, node);
          if (ts.isStringLiteral(init)) record(src, () => t.literal(sf, init, 0, intrinsic ? undefined : `<${tag} ${name}>`, "prop"));
          else if (ts.isJsxExpression(init) && init.expression) {
            const e = init.expression;
            record(src, () => t.expr(sf, e, 0, 0));
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return t.hits.map((hit) => {
    const src = srcOf.get(hit);
    return src ? { hit, src } : { hit };
  });
}

/** The literal's kind as the row shows it: a string child of JSX is JSX text. */
function kindOf(hit: TextHit): TextSourceKind {
  return ts.isJsxExpression(hit.node.parent) && (ts.isJsxElement(hit.node.parent.parent) || ts.isJsxFragment(hit.node.parent.parent))
    ? "jsx-text"
    : hit.source.kind;
}

function rendered(hit: TextHit): string | undefined {
  return literalText(hit.sf, hit.node);
}

/** Every match of `find` in the app's visible copy, in file / line order. */
export function findTextMatches(project: TextProject, find: string, opts: ReplaceTextOptions = {}): TextMatches {
  if (!find.trim()) return { matches: [], truncated: false };
  const re = searchRegExp(find, opts);
  const out: TextMatch[] = [];
  const all = collect(project).sort(
    (a, b) => a.hit.source.file.localeCompare(b.hit.source.file) || a.hit.source.line - b.hit.source.line || a.hit.source.column - b.hit.source.column,
  );
  for (const { hit, src } of all) {
    const text = rendered(hit);
    if (text === undefined) continue;
    const { file, line, column, at, via } = hit.source;
    occurrences(text, re).forEach((o, n) => {
      const pre = text.slice(Math.max(0, o.index - CONTEXT), o.index);
      const post = text.slice(o.index + o.length, o.index + o.length + CONTEXT);
      out.push({
        id: `${at}#${n}`,
        file,
        line,
        column,
        at,
        kind: kindOf(hit),
        ...(via ? { via } : {}),
        text,
        index: o.index,
        length: o.length,
        before: (o.index > CONTEXT ? "…" : "") + pre.replace(/\s+/g, " "),
        match: text.slice(o.index, o.index + o.length),
        after: post.replace(/\s+/g, " ") + (o.index + o.length + CONTEXT < text.length ? "…" : ""),
        ...(src ? { src } : {}),
      });
    });
  }
  return out.length > MAX_MATCHES ? { matches: out.slice(0, MAX_MATCHES), truncated: true } : { matches: out, truncated: false };
}

/** Replace the occurrences numbered `keep` (all when undefined) of `re` in `text`. */
function replaceSome(text: string, re: RegExp, replacement: (m: string) => string, keep?: ReadonlySet<number>): string {
  let n = 0;
  re.lastIndex = 0;
  return text.replace(re, (m) => (keep === undefined || keep.has(n++) ? replacement(m) : m));
}

export interface ReplaceTextRequest extends ReplaceTextOptions {
  find: string;
  replace: string;
  /** Match ids from {@link findTextMatches} to apply; all matches when omitted. */
  ids?: readonly string[];
}

export interface ReplaceTextPlan {
  files: Array<{ file: string; before: string; after: string }>;
  /** How many occurrences change. */
  count: number;
}

/**
 * The new contents of every file the ticked matches touch. Throws {@link ReplaceTextError}:
 * `invalid` (empty search, or nothing would change), `no-matches`, or `stale` when an id no
 * longer points at a match (the code changed since the search; search again).
 */
export function planReplaceText(project: TextProject, req: ReplaceTextRequest): ReplaceTextPlan {
  if (!req.find.trim()) throw new ReplaceTextError("invalid", "Type the text to find.");
  if (req.find === req.replace) throw new ReplaceTextError("invalid", "The replacement is the same as the text to find.");
  const re = searchRegExp(req.find, req);
  const wanted = req.ids ? new Set(req.ids) : undefined;
  const found = new Set<string>();
  const edits = new Map<string, Array<{ start: number; end: number; text: string; sf: ts.SourceFile }>>();
  let count = 0;
  for (const { hit } of collect(project)) {
    const text = rendered(hit);
    if (text === undefined) continue;
    const occ = occurrences(text, re);
    if (!occ.length) continue;
    const keep = new Set<number>();
    occ.forEach((_, n) => {
      const id = `${hit.source.at}#${n}`;
      if (!wanted || wanted.has(id)) {
        keep.add(n);
        found.add(id);
      }
    });
    if (!keep.size) continue;
    count += keep.size;
    const next = replaceSome(text, re, () => req.replace, keep);
    const edit = rewriteLiteral(hit, re, keep, req.replace, next);
    const list = edits.get(hit.source.file) ?? [];
    list.push(edit);
    edits.set(hit.source.file, list);
  }
  if (wanted) {
    const missing = [...wanted].filter((id) => !found.has(id));
    if (missing.length) {
      throw new ReplaceTextError("stale", `The code changed since the search (${missing[0]} is no longer a match); search again.`);
    }
  }
  if (!count) throw new ReplaceTextError("no-matches", `No visible text matches "${req.find}".`);
  const files: ReplaceTextPlan["files"] = [];
  for (const [file, list] of [...edits].sort(([a], [b]) => a.localeCompare(b))) {
    const before = list[0]!.sf.text;
    let after = before;
    for (const e of [...list].sort((a, b) => b.start - a.start)) after = after.slice(0, e.start) + e.text + after.slice(e.end);
    files.push({ file, before, after });
  }
  return { files, count };
}

/** The source splice that makes `hit` render `next`, keeping its quotes, whitespace and entities where it can. */
function rewriteLiteral(
  hit: TextHit,
  re: RegExp,
  keep: ReadonlySet<number>,
  replacement: string,
  next: string,
): { start: number; end: number; text: string; sf: ts.SourceFile } {
  const { sf, node } = hit;
  const start = node.getStart(sf);
  if (!ts.isJsxText(node)) return { start, end: node.end, text: writeLiteral(sf, node, next), sf };
  // JSX text: replace in the source as written when that renders the same (keeps line breaks and entities)…
  const raw = sf.text.slice(start, node.end);
  if (occurrences(raw, re).length === occurrences(renderedJsxText(raw), re).length) {
    const edited = replaceSome(raw, re, () => escapeJsxText(replacement), keep);
    if (renderedJsxText(edited) === next) return { start, end: node.end, text: edited, sf };
  }
  // …otherwise rewrite the visible part, keeping the whitespace around it.
  const lead = /^\s*/.exec(raw)![0].length;
  const trail = /\s*$/.exec(raw)![0].length;
  return { start: start + lead, end: node.end - trail, text: escapeJsxText(next), sf };
}

export interface ReplaceTextResult {
  files: string[];
  diffs: FileDiff[];
  count: number;
}

/**
 * Apply {@link planReplaceText} to the files under `root`. Every file is checked against what
 * was planned right before writing, so a hand edit in between is `stale`, not overwritten.
 */
export async function replaceTextOnDisk(root: string, req: ReplaceTextRequest, project: TextProject = diskProject(root)): Promise<ReplaceTextResult> {
  const plan = planReplaceText(project, req);
  for (const f of plan.files) {
    const now = await readFile(resolveInsideRoot(root, f.file), "utf8");
    if (now !== f.before) throw new ReplaceTextError("stale", `${f.file} changed while replacing; search again.`);
  }
  assertInDesignerScope(
    root,
    plan.files.map((f) => f.file),
  );
  for (const f of plan.files) await writeFileAtomic(resolveInsideRoot(root, f.file), f.after, "utf8");
  const diffs: FileDiff[] = [];
  const dir = await mkdtemp(join(tmpdir(), "inspa-replace-diff-"));
  try {
    for (const f of plan.files) {
      try {
        diffs.push(await buildFileDiff(dir, f.file, Buffer.from(f.before), Buffer.from(f.after)));
      } catch {
        diffs.push({ file: f.file, status: "modified", diff: "", added: 0, removed: 0 });
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { files: plan.files.map((f) => f.file), diffs, count: plan.count };
}

/** The step's line in History and the handoff: `Replace "Invoice" → "Bill" (3 in 2 files)`. */
export function replaceStepPrompt(find: string, replace: string, count: number, files: number): string {
  const clip = (t: string) => (t.length > 40 ? `${t.slice(0, 37)}…` : t);
  return `Replace "${clip(find)}" → "${clip(replace)}" (${count} in ${files} file${files === 1 ? "" : "s"})`;
}
