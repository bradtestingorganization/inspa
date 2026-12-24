/**
 * Reset element to session start (#470): put one element's code back the way it was when the
 * design session started, keeping every other change of the session, as one deterministic step
 * (no agent).
 *
 *   revertElementSource({ file: "src/App.tsx", current, base, line: 12, column: 7, css })
 *     → { changed: true, code, css: { "src/App.css": … }, cssChanges: [...] }
 *
 * - **The JSX.** The element at `line:column` (the `<` the Vite plugin stamps) is matched to its
 *   session-start self through a line diff of the file: when its first line is unchanged it is
 *   the element at the same place in the old file; when that line changed, it is the element
 *   with the same tag at the same position among the changed lines (or, when the counts differ,
 *   the one whose opening tag is identical). The element's whole source range (its subtree) is
 *   replaced with the old one; the rest of the file stays byte for byte.
 * - **Its CSS.** Class names used only by this element (its subtree) in the file, then and now,
 *   are its own. Their rules in the CSS files the component imports (`import "./X.css"`,
 *   `import s from "./X.module.css"`), whose selectors are just that class (plus pseudo-classes
 *   or attribute selectors, e.g. `.card__title:hover`), go back to their session-start text: a
 *   changed rule is restored, a rule added in the session is removed, a removed one is added back.
 *   Rules shared with other elements (`.table td`, a class used twice) are left alone.
 *
 * Refused (nothing written), with a reason: `new` (the element didn't exist at the session
 * start), `unmapped` (it can't be matched safely), `not-found` (no element at that location),
 * `invalid` (a bad location).
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts = require("typescript");
import { writeFileAtomic } from "../atomic-write.js";
import { resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "../edit/diff.js";
import { findJsxElement } from "../edit/text.js";
import { fileAtCheckpoint, type Session } from "./session.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type RevertRefusal = "new" | "unmapped" | "not-found" | "invalid";

export class RevertElementError extends Error {
  readonly reason: RevertRefusal;
  constructor(reason: RevertRefusal, message: string) {
    super(message);
    this.name = "RevertElementError";
    this.reason = reason;
  }
}

/** One co-located CSS file, now and at the session start (null = it didn't exist). */
export interface RevertCssFile {
  file: string;
  current: string | null;
  base: string | null;
}

export interface RevertCssChange {
  file: string;
  selector: string;
  change: "restored" | "removed" | "re-added";
}

export interface RevertSourceResult {
  /** The element's tag, e.g. `Button` or `div`. */
  tag: string;
  /** Where the element starts after the reset (1-based; it doesn't move). */
  line: number;
  column: number;
  /** Anything to change: its JSX or one of its CSS rules differs from the session start. */
  changed: boolean;
  jsxChanged: boolean;
  /** The file's new text. */
  code: string;
  /** New text of each CSS file that changes. */
  css: Record<string, string>;
  cssChanges: RevertCssChange[];
}

type El = ts.JsxElement | ts.JsxSelfClosingElement;

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

const parse = (file: string, code: string) => ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
const opening = (el: El) => (ts.isJsxElement(el) ? el.openingElement : el);
const tagOf = (el: El, sf: ts.SourceFile) => opening(el).tagName.getText(sf);

function allElements(sf: ts.SourceFile): El[] {
  const out: El[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const MAX_CELLS = 4_000_000;

/**
 * For each line of `cur`, the index of the same line in `base` (a longest-common-subsequence
 * line match), or -1 for a line that changed or was added.
 */
export function matchLines(base: string[], cur: string[]): Int32Array {
  const map = new Int32Array(cur.length).fill(-1);
  let pre = 0;
  while (pre < base.length && pre < cur.length && base[pre] === cur[pre]) {
    map[pre] = pre;
    pre++;
  }
  let suf = 0;
  while (suf < base.length - pre && suf < cur.length - pre && base[base.length - 1 - suf] === cur[cur.length - 1 - suf]) {
    map[cur.length - 1 - suf] = base.length - 1 - suf;
    suf++;
  }
  const a = base.slice(pre, base.length - suf);
  const b = cur.slice(pre, cur.length - suf);
  const n = a.length;
  const m = b.length;
  if (!n || !m) return map;
  if ((n + 1) * (m + 1) > MAX_CELLS)
    throw new RevertElementError("unmapped", "This file changed too much in the session to match the element to its start. Use Undo or History instead.");
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      map[pre + j] = pre + i;
      i++;
      j++;
    } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) i++;
    else j++;
  }
  return map;
}

const lineOf = (sf: ts.SourceFile, el: El) => sf.getLineAndCharacterOfPosition(el.getStart(sf)).line;
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** The session-start element matching `el` (see the module comment), or a refusal. */
function mapElement(curSf: ts.SourceFile, baseSf: ts.SourceFile, el: El, map: Int32Array, baseLines: number): El {
  const tag = tagOf(el, curSf);
  const pos = curSf.getLineAndCharacterOfPosition(el.getStart(curSf));
  const bl = map[pos.line]!;
  if (bl >= 0) {
    const hit = findJsxElement(baseSf, bl + 1, pos.character + 1);
    if (hit && tagOf(hit, baseSf) === tag) return hit;
  }
  // The element's first line changed (or was added): match it among the changed lines around it.
  let pc = pos.line - 1;
  while (pc >= 0 && map[pc]! < 0) pc--;
  let nc = pos.line + 1;
  while (nc < map.length && map[nc]! < 0) nc++;
  const pb = pc >= 0 ? map[pc]! : -1;
  const nb = nc < map.length ? map[nc]! : baseLines;
  const inRange = (sf: ts.SourceFile, lo: number, hi: number) =>
    allElements(sf).filter((e) => {
      const l = lineOf(sf, e);
      return l > lo && l < hi && tagOf(e, sf) === tag;
    });
  const curCands = inRange(curSf, pc, nc);
  const baseCands = inRange(baseSf, pb, nb);
  if (!baseCands.length)
    throw new RevertElementError("new", `This <${tag}> was added in this session, so it has no session-start version. Delete it or use Undo instead.`);
  const idx = curCands.indexOf(el);
  if (curCands.length === baseCands.length && idx >= 0) return baseCands[idx]!;
  const head = squash(opening(el).getText(curSf));
  const same = baseCands.filter((e) => squash(opening(e).getText(baseSf)) === head);
  if (same.length === 1) return same[0]!;
  throw new RevertElementError(
    "unmapped",
    `Can't tell which <${tag}> this was at the session start: the code around it changed too much. Use Undo or History instead.`,
  );
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (cls: string) => new RegExp(`(?<![\\w-])${escapeRe(cls)}(?![\\w-])`);

/** Class-name-like words in the `className` / `class` attributes of `el` and its subtree. */
function classWords(el: El, sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isJsxAttribute(n) && /^(className|class)$/.test(n.name.getText(sf)) && n.initializer) {
      for (const m of n.initializer.getText(sf).matchAll(/-?[A-Za-z_][\w-]*/g)) out.add(m[0]);
    }
    ts.forEachChild(n, visit);
  };
  visit(el);
  return out;
}

/** Root-relative paths of the CSS files `code` imports with a relative specifier. */
export function cssImports(code: string, file: string): string[] {
  const sf = parse(file, code);
  const out: string[] = [];
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const spec = st.moduleSpecifier.text;
    if (!/^\.\.?\//.test(spec) || !/\.css$/i.test(spec)) continue;
    out.push(path.posix.normalize(path.posix.join(path.posix.dirname(file.replace(/\\/g, "/")), spec)));
  }
  return out;
}

interface CssBlock {
  prelude: string;
  /** Ancestor preludes (at-rules), outermost first. */
  ctx: string[];
  start: number;
  end: number;
}

/** Every `{…}` block of a stylesheet, with its prelude and where it starts and ends. */
function cssBlocks(css: string): CssBlock[] {
  const out: CssBlock[] = [];
  const stack: Array<{ prelude: string; start: number }> = [];
  let pstart = -1;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === "/" && css[i + 1] === "*") {
      const e = css.indexOf("*/", i + 2);
      i = e < 0 ? css.length : e + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (pstart < 0) pstart = i;
      let j = i + 1;
      while (j < css.length && css[j] !== ch) j += css[j] === "\\" ? 2 : 1;
      i = j;
      continue;
    }
    if (ch === "{") {
      stack.push({ prelude: css.slice(pstart < 0 ? i : pstart, i).trim(), start: pstart < 0 ? i : pstart });
      pstart = -1;
    } else if (ch === "}") {
      const open = stack.pop();
      if (open) out.push({ prelude: open.prelude, ctx: stack.map((s) => s.prelude), start: open.start, end: i + 1 });
      pstart = -1;
    } else if (ch === ";") pstart = -1;
    else if (pstart < 0 && !/\s/.test(ch)) pstart = i;
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Is every selector of `prelude` just one of `owned`'s classes (plus pseudo-classes / attribute selectors)? */
function ownsRule(prelude: string, owned: Set<string>): boolean {
  if (!prelude || prelude.startsWith("@")) return false;
  return prelude.split(",").every((part) => {
    const m = /^\.(-?[A-Za-z_][\w-]*)((?::{1,2}[\w-]+(?:\([^)]*\))?|\[[^\]]*\])*)$/.exec(part.trim());
    return !!m && owned.has(m[1]!);
  });
}

const ruleKey = (b: CssBlock) => [...b.ctx.map(squash), squash(b.prelude)].join(" § ");

/** Restore the rules of `owned` classes in one CSS file; null when nothing changes. */
function revertCss(cur: string, base: string | null, owned: Set<string>, file: string): { css: string; changes: RevertCssChange[] } | null {
  const rulesOf = (css: string) => cssBlocks(css).filter((b) => b.ctx.every((c) => c.startsWith("@")) && ownsRule(b.prelude, owned));
  const curRules = rulesOf(cur);
  const baseRules = base === null ? [] : rulesOf(base);
  const byKey = (list: CssBlock[]) => {
    const m = new Map<string, CssBlock[]>();
    for (const b of list) m.set(ruleKey(b), [...(m.get(ruleKey(b)) ?? []), b]);
    return m;
  };
  const curBy = byKey(curRules);
  const baseBy = byKey(baseRules);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const changes: RevertCssChange[] = [];
  for (const [key, list] of curBy) {
    const olds = baseBy.get(key) ?? [];
    list.forEach((c, i) => {
      const b = olds[i];
      if (b) {
        const text = base!.slice(b.start, b.end);
        if (text !== cur.slice(c.start, c.end)) {
          edits.push({ start: c.start, end: c.end, text });
          changes.push({ file, selector: squash(c.prelude), change: "restored" });
        }
        return;
      }
      // Added in the session: remove it with its line (and the blank line before it).
      let s = c.start;
      while (s > 0 && (cur[s - 1] === " " || cur[s - 1] === "\t")) s--;
      let e = c.end;
      while (e < cur.length && (cur[e] === " " || cur[e] === "\t")) e++;
      if (cur[e] === "\n") e++;
      if (cur[s - 1] === "\n" && cur[s - 2] === "\n") s--;
      edits.push({ start: s, end: e, text: "" });
      changes.push({ file, selector: squash(c.prelude), change: "removed" });
    });
  }
  for (const [key, list] of baseBy) {
    const have = curBy.get(key)?.length ?? 0;
    for (const b of list.slice(have)) {
      // Removed in the session: add it back, at the end of the file or of its at-rule.
      const text = base!.slice(b.start, b.end);
      if (!b.ctx.length) {
        const at = cur.length;
        edits.push({ start: at, end: at, text: (cur.endsWith("\n") || !cur ? "" : "\n") + (cur ? "\n" : "") + text + "\n" });
      } else {
        const parent = cssBlocks(cur).find(
          (p) => squash(p.prelude) === squash(b.ctx[b.ctx.length - 1]!) && p.ctx.map(squash).join("§") === b.ctx.slice(0, -1).map(squash).join("§"),
        );
        if (!parent) continue;
        let indent = "";
        for (let k = b.start - 1; k >= 0 && (base![k] === " " || base![k] === "\t"); k--) indent = base![k] + indent;
        let at = parent.end - 1;
        while (at > 0 && (cur[at - 1] === " " || cur[at - 1] === "\t")) at--;
        const nl = cur[at - 1] === "\n" ? "" : "\n";
        edits.push({ start: at, end: at, text: `${nl}${indent}${text}\n` });
      }
      changes.push({ file, selector: squash(b.prelude), change: "re-added" });
    }
  }
  if (!edits.length) return null;
  let out = cur;
  for (const ed of edits.sort((x, y) => y.start - x.start)) out = out.slice(0, ed.start) + ed.text + out.slice(ed.end);
  return { css: out, changes };
}

/** Blank out `[start, end)` so words inside it don't count as used elsewhere. */
const outside = (code: string, start: number, end: number) => code.slice(0, start) + " ".repeat(end - start) + code.slice(end);

/** Reset the element at `line:column` of `current` to its version in `base` (see the module comment). Pure. */
export function revertElementSource(input: {
  file: string;
  current: string;
  base: string | null;
  line: number;
  column: number;
  css?: RevertCssFile[];
}): RevertSourceResult {
  const curSf = parse(input.file, input.current);
  const el = findJsxElement(curSf, input.line, input.column);
  if (!el) throw new RevertElementError("not-found", `No element starts at ${input.file}:${input.line}:${input.column}. Reload the app and select it again.`);
  const tag = tagOf(el, curSf);
  if (input.base === null) throw new RevertElementError("new", `${input.file} was created in this session, so this <${tag}> has no session-start version.`);
  const baseSf = parse(input.file, input.base);
  const map = matchLines(input.base.split("\n"), input.current.split("\n"));
  const old = mapElement(curSf, baseSf, el, map, input.base.split("\n").length);

  const start = el.getStart(curSf);
  const oldStart = old.getStart(baseSf);
  const oldText = input.base.slice(oldStart, old.end);
  const jsxChanged = oldText !== input.current.slice(start, el.end);
  const code = input.current.slice(0, start) + oldText + input.current.slice(el.end);

  const restCur = outside(input.current, start, el.end);
  const restBase = outside(input.base, oldStart, old.end);
  const owned = new Set([...classWords(el, curSf), ...classWords(old, baseSf)].filter((w) => !wordRe(w).test(restCur) && !wordRe(w).test(restBase)));
  const css: Record<string, string> = {};
  const cssChanges: RevertCssChange[] = [];
  if (owned.size) {
    for (const f of input.css ?? []) {
      if (f.current === null) continue;
      const r = revertCss(f.current, f.base, owned, f.file);
      if (!r) continue;
      css[f.file] = r.css;
      cssChanges.push(...r.changes);
    }
  }
  const pos = curSf.getLineAndCharacterOfPosition(start);
  return { tag, line: pos.line + 1, column: pos.character + 1, changed: jsxChanged || cssChanges.length > 0, jsxChanged, code, css, cssChanges };
}

export interface RevertElementPlan {
  /** The JSX file. */
  file: string;
  /** Where the element starts (before and after the reset). */
  src: string;
  tag: string;
  changed: boolean;
  jsxChanged: boolean;
  cssChanges: RevertCssChange[];
  /** Every file the reset writes (the JSX file first when it changes). */
  files: string[];
}

export interface RevertElementResult extends RevertElementPlan {
  diffs: FileDiff[];
}

/** History / step title: `Reset <Button> to session start`. */
export function revertStepPrompt(tag: string): string {
  return `Reset <${tag}> to session start`;
}

async function readOrNull(abs: string): Promise<string | null> {
  return readFile(abs, "utf8").catch(() => null);
}

async function onDisk(
  root: string,
  session: Session,
  target: string,
  write: boolean,
): Promise<{ plan: RevertElementPlan; before: Record<string, string>; after: Record<string, string> }> {
  let loc;
  try {
    loc = resolveSource(root, target);
  } catch (e) {
    throw new RevertElementError("invalid", (e as Error).message);
  }
  const current = await readResolved(loc).catch(() => null);
  if (current === null) throw new RevertElementError("not-found", `${loc.file} doesn't exist.`);
  const baseBuf = await fileAtCheckpoint(session, 0, loc.file);
  const base = baseBuf === null ? null : baseBuf.toString("utf8");
  const cssFiles = [...new Set([...cssImports(current, loc.file), ...(base === null ? [] : cssImports(base, loc.file))])];
  const css: RevertCssFile[] = [];
  for (const f of cssFiles) {
    let cssAbs: string;
    try {
      cssAbs = resolveInsideRoot(root, f);
    } catch {
      continue;
    }
    const b = await fileAtCheckpoint(session, 0, f);
    css.push({ file: f, current: await readOrNull(cssAbs), base: b === null ? null : b.toString("utf8") });
  }
  const r = revertElementSource({ file: loc.file, current, base, line: loc.line, column: loc.column ?? 1, css });
  const before: Record<string, string> = {};
  const after: Record<string, string> = {};
  if (r.jsxChanged) {
    before[loc.file] = current;
    after[loc.file] = r.code;
  }
  for (const [f, text] of Object.entries(r.css)) {
    before[f] = css.find((c) => c.file === f)!.current!;
    after[f] = text;
  }
  if (write) {
    for (const [f, text] of Object.entries(after)) {
      if (f === loc.file) commitSource(loc, text);
      else await writeFileAtomic(resolveInsideRoot(root, f), text, "utf8");
    }
  }
  const plan: RevertElementPlan = {
    file: loc.file,
    src: `${loc.file}:${r.line}:${r.column}`,
    tag: r.tag,
    changed: r.changed,
    jsxChanged: r.jsxChanged,
    cssChanges: r.cssChanges,
    files: Object.keys(after),
  };
  return { plan, before, after };
}

/** What resetting the element at `target` would do, nothing written. */
export async function planRevertElement(root: string, session: Session, target: string): Promise<RevertElementPlan> {
  return (await onDisk(root, session, target, false)).plan;
}

/** Reset the element at `target` to the session start on disk (its JSX and its own CSS rules). */
export async function revertElementOnDisk(root: string, session: Session, target: string): Promise<RevertElementResult> {
  const { plan, before, after } = await onDisk(root, session, target, true);
  const diffs: FileDiff[] = [];
  if (plan.files.length) {
    const dir = await mkdtemp(join(tmpdir(), "inspa-revert-diff-"));
    try {
      for (const f of plan.files) {
        try {
          diffs.push(await buildFileDiff(dir, f, Buffer.from(before[f]!), Buffer.from(after[f]!)));
        } catch {
          diffs.push({ file: f, status: "modified", diff: "", added: 0, removed: 0 });
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  return { ...plan, diffs };
}
