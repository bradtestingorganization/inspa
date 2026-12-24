/**
 * The landing check (#1592): an agent edit lands on the element that was selected, or is refused,
 * and a save made by someone else while the agent ran is never lost and never becomes the agent's.
 *
 * An agent is told where the selected element is (file, line, the source around it) when its run
 * starts. It then works for seconds or minutes, and the file can change under it meanwhile: an
 * editor save, a formatter, another tool. A line added above the element moves it, and an agent
 * that goes by the line it was told changes the element that now sits there. An agent that writes
 * the whole file from what it read earlier wipes the other save out. Direct edits are safe from
 * this by a compare-and-write on the file's text; an agent writes the file itself, so its result
 * is checked afterwards instead.
 *
 * It is a three-way problem, the same for every agent: BASE is the file when the agent started,
 * THEIRS what someone else made of it during the run, RESULT the file after the agent wrote.
 *
 * One `LandingGuard` per agent call:
 *   1. **start**: the text of every selected element's file is kept (BASE), right after the
 *      agent's context was built from it (a file that changed in between fails the edit before
 *      the agent starts);
 *   2. **during the run** every text those files have is kept, in order, each with who wrote it:
 *      - the platform's change notification on each file's folder reads the file once it has
 *        been quiet for `SETTLE_MS` (a write is not one step), and the files are also looked at
 *        every `POLL_MS` (a `stat`) as a backstop;
 *      - an adapter that can tell says which file its agent is about to write
 *        (`RunOptions.beforeWrite`): the file is read at that moment, and the next text it gets
 *        is the agent's; every other text is someone else's. One exception (#1761): a read that
 *        finds the file empty while that write is awaited is the write caught half-way (a write
 *        that empties the file and then fills it is two steps); it is not kept, and the next
 *        non-empty text is the write, unless the file was replaced meanwhile (another inode: a
 *        save by rename), which is someone else's. The file is then marked: if any text after
 *        that read is not the agent's, someone saved while the agent was writing and which text
 *        is whose cannot be told, so the edit is refused (never "done"), nothing is written back,
 *        and the message names the copies (`restore`, `refusedMessage`);
 *      - an adapter that cannot (it reports a write only after it happened, `wrote`): of the
 *        texts the file got since the last report, the last is the agent's and the ones before
 *        it are someone else's. A read after a change notification that finds the file empty in
 *        the same inode is a write caught half-way here too (#365): it is not kept, and only the
 *        final look of the run (or a report) keeps a file that stays empty;
 *   3. **end** (`verify`): THEIRS is the text right before the agent's first write (`P`), the
 *      agent's contribution is `P` to the text after its last write. Nothing of someone else's
 *      before that: the result stands as it always did. Otherwise the strict path: every selected
 *      element is found again in `P` by its source (the n-th element with exactly that source,
 *      when `P` has as many of them as BASE; anything else cannot be told apart and is refused),
 *      and every hunk of the agent's contribution must be a change to a selected element itself
 *      (inside its source, and not only to the opening tag of an element inside it), or an added
 *      import (every import that was there still there; a changed or removed one is no exception). Anything else is refused: a neighbour, a child, another part of the file, another
 *      file, and a rewrite from an earlier read (it shows as hunks that take THEIRS back out);
 *   4. **refused** (`restore`): every file the agent wrote is put back to its `P`, byte for byte.
 *      If someone saved it again after the agent's last write, that later change is merged onto
 *      `P` (`git merge-file`), and when that conflicts the file is left as they saved it.
 *      Loss-proof (#1761), whatever the attribution: right before any write, what the file holds
 *      is copied to `.inspa/recovered/<time>/<file>` (the last `RECOVERED_KEEP` kept, git-ignored),
 *      and no copy means no write; every text read during the run that is not surely the agent's
 *      is copied there too, as it is read (`saves/`); a file left as it is keeps a copy of its `P`;
 *      and the designer is told every copy (`refusedMessage`), and when the text written drops a
 *      line that was on disk and that no write attributed to the agent added. A text of the agent's
 *      that brought new lines into the file in more than one place at once is not surely its own
 *      (a save in the same instant reads as part of it, #1787): an undo that takes it out says on
 *      its message that a recent change of the person's may have gone. Every refusal that wrote a
 *      file names the copy of it as it was in its first line, since a save in the same instant as
 *      the agent's write cannot always be told from it (#1787);
 *   5. **an agent that cannot announce** (Codex, Cursor) and nothing of someone else's seen:
 *      its edit stands as it always did, also where it changed the file outside the selected
 *      elements (a helper, a constant, a style: ordinary work). The edit then says so
 *      (`alsoChanged`, a line in its summary), because of the limit below;
 *   6. **accepted** with something of someone else's in it (`split`): what each file held without
 *      the agent's change, so the caller can record the other save as its own step first and the
 *      agent's step holds the agent's change only (#1595).
 *
 * ## What can still go wrong, and for whom
 * Only for an agent that cannot announce its writes (Codex, Cursor, an adapter without
 * `beforeWrite`): a save made in the same instant as the agent's write may be overwritten by it,
 * or be taken as part of the agent's step (and undone with it). "The same instant" is: both writes
 * reach the file before Inspa reads it once. Inspa reads `SETTLE_MS` after the platform's
 * change notification (and every `POLL_MS` as a backstop). Measured on an M1 Mac, 200 trials per
 * gap between a save and a silent agent's write: the save was seen 200/200 times at a gap of 15 ms
 * or more, 163/200 at 10 ms, 61/200 at 8 ms, 1/200 at 5 ms and never below that. So the window is
 * about 15 ms; a save seen goes down the strict path (3) like for any agent. An edit made in
 * that window that also changed the file outside the selection carries the `alsoChanged` line.
 * The announcing path (Claude, and the fake agent unless told otherwise) does not have this
 * limit: the file is read at the moment before each of its writes. Its own limits: a save that
 * lands within `SETTLE_MS` after its write is read together with it and counts as the agent's
 * (nothing is overwritten); and a write it announced that then failed, where the next change of
 * that file within `ANNOUNCED_MS` is taken to be that write.
 * Files other than the selected elements' are not watched: what an agent wrote over there is
 * known only when it announced the write.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import ts = require("typescript");
import type { EditContext, WriteExpectation } from "@inspa/agents";
import { resolveInside } from "@inspa/agents";
import { SCRATCH_DIR, SCRATCH_GITIGNORE } from "../scratch.js";
import type { SourceLocation } from "../source.js";

/** What the designer reads when an edit is refused by the landing check. */
export const FILE_CHANGED_MESSAGE = "The file changed while your agent was working, so the change was undone. Try again.";
/** The line an edit's summary gets when an agent that cannot announce its writes also changed `files` outside the selected element. */
export function alsoChangedNote(files: readonly string[]): string {
  return `Your agent also changed other parts of ${files.join(", ")}, outside the selected element. The step's diff shows them.`;
}
/**
 * A file a refused edit did not cleanly put back (#1761):
 * - `left`: it was not written at all, because no copy of what it holds could be made first;
 * - `dropped` set: it was put back, but that many lines that were in it are not, and not one of
 *   them is one the agent's writes added;
 * - otherwise it could not be put back: `copy` holds what it held right before the agent's first
 *   write (undefined: it did not exist then, `created`, or no copy could be made).
 */
export interface NotRestored {
  /** Root-relative file. */
  file: string;
  /** Root-relative copy of what it held before the agent wrote (see above). */
  copy?: string;
  /** It did not exist before the agent wrote it. */
  created?: boolean;
  /** Lines it held that the undo took out and that no write attributed to the agent added. */
  dropped?: number;
  /** Not written back: no copy of it could be made first. */
  left?: boolean;
  /** Not written back: someone saved it while the agent was writing it, and which text is whose cannot be told. */
  unsure?: boolean;
  /**
   * It was put back, but a text the undo took out was not surely the agent's alone (#1787): it
   * changed the file in more than one place at once, as a save landing in the same instant as the
   * agent's write does, and that save went out with the agent's change.
   */
  mixed?: boolean;
}

/** What an undo did (`LandingGuard.restore`). */
export interface UndoReport {
  /** Root-relative files that now hold nothing of the agent's (as far as Inspa can tell). */
  restored: string[];
  /** Root-relative files that could not be put back, or were not written for want of a copy. */
  failed: string[];
  /** The files not cleanly put back, and why (see `NotRestored`). */
  kept: NotRestored[];
  /** Every file the undo wrote, and the copy of what it held just before (#1761): there is never a write without one. */
  backups: Array<{ file: string; copy: string }>;
  /** Copies of the texts the guard saw someone else (or nobody it could name) save during the run, root-relative. */
  saves: string[];
}

/**
 * What the designer reads when an edit was refused by the landing check (#1761). It never says
 * "undone" of a file that is not, and whenever the undo wrote a file it names the copy of what
 * that file held just before, whatever the attribution: a save landing in the same instant as
 * the agent's write can be taken for the agent's, and that copy is where it is then.
 */
export function refusedMessage(undo: Pick<UndoReport, "kept" | "backups" | "saves">): string {
  const { kept, backups, saves } = undo;
  // Nothing written and no other text read: the plain line.
  if (!kept.length && !backups.length && !saves.length) return FILE_CHANGED_MESSAGE;
  const notBack = kept.filter((f) => f.dropped === undefined && !f.mixed);
  const each = notBack.map((f) => {
    if (f.left) return `${f.file} was left as it is, with your agent's change in it: Inspa could not save a copy of it first, so it did not write over it.`;
    if (f.unsure) {
      const was = f.copy ? ` What it held before your agent wrote it is kept at ${f.copy}.` : "";
      return `Someone saved ${f.file} while your agent was writing it, and Inspa cannot tell which text is whose, so it left ${f.file} as it is now.${was}`;
    }
    const now = `${f.file} still has your agent's change in it, with anything saved after it.`;
    if (f.created) return `${now} It did not exist before your agent wrote it.`;
    if (f.copy) return `${now} What it held before your agent wrote it is kept in ${f.copy}.`;
    return `${now} Inspa could not keep a copy of what it held before; use Undo or git to get it back.`;
  });
  /** Put back, but the undo took out lines Inspa cannot tell were the agent's, or a text not surely the agent's alone (#1787). */
  const lost = kept
    .filter((f) => f.dropped !== undefined || f.mixed)
    .map((f) => {
      const lines = f.dropped !== undefined ? ` (${f.dropped === 1 ? "1 line" : `${f.dropped} lines`} that Inspa cannot tell were your agent's)` : "";
      return `${f.file} may have lost a recent change of yours${lines}, saved at the same moment as your agent's write.`;
    });
  // saves: `<dir>/saves/<n>/<file>`, grouped by file.
  const byFile = new Map<string, string[]>();
  for (const copy of saves) {
    const file = copy.split("/saves/")[1]?.split("/").slice(1).join("/") ?? copy;
    byFile.set(file, [...(byFile.get(file) ?? []), copy]);
  }
  const seen = [...byFile].map(([file, at]) => `What was saved to ${file} while your agent worked is kept at ${at.join(", ")}.`);
  // #1787: a refusal means someone else's text was read, and a save in the same instant as the agent's
  // write cannot be told from it: the first line always names the copy of the file as it was before the undo.
  const copies = backups.map((b) => b.copy);
  const asItWas = !copies.length
    ? []
    : [copies.length === 1 ? `Your file as it was is saved at ${copies[0]}.` : `Your files as they were are saved at ${copies.join(", ")}.`];
  const head = notBack.length
    ? "The file changed while your agent was working, and Inspa could not undo the agent's change everywhere."
    : "The file changed while your agent was working, so the change was undone.";
  return [head, ...asItWas, ...(notBack.length ? [] : ["Try again."]), ...lost, ...each, ...seen].join(" ");
}
/** Where a refused edit keeps its copies (#1761), under the project's `.inspa/`. */
export const RECOVERED_DIR = "recovered";
/** How many undo copies (`.inspa/recovered/<time>/`) a project keeps; the oldest go first. */
export const RECOVERED_KEEP = 20;

/** What the designer reads when the file changed between building the agent's context and starting it. */
export const FILE_CHANGED_AT_START_MESSAGE = "The file changed just as your agent was starting, so nothing was changed. Try again.";

/** How often the selected files are looked at during a run. */
export const POLL_MS = 20;
/**
 * How long a file must have been quiet before a reported change is read. A write is not one step
 * (the file is emptied, then filled; an editor may write it twice), and a read in the middle of
 * one would take half a file for a text of its own.
 */
export const SETTLE_MS = 4;
/** How long after an adapter announced a write the next text of that file is taken to be that write. */
const ANNOUNCED_MS = 5000;
/**
 * #1780: the longest a write's tool call is taken to go on after the agent's text was seen, when the
 * adapter's end-of-call signal (`afterWrite`) does not come first. Claude Code gives each hook 60 s by
 * default; a formatter takes well under a second, so the window is capped far below that.
 */
export const HOOK_WINDOW_MS = 10_000;

/** Old lines `[a0, a1)` became new lines `[b0, b1)` (0-based, half-open). */
export interface LineHunk {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

const LINES = /\r?\n/;
/** Above this many cells the middle of a diff is one hunk (a file rewritten from top to bottom). */
const MAX_DIFF_CELLS = 4_000_000;

/** A line diff of `a` → `b` (longest common subsequence), as the hunks that differ, in order. */
export function lineHunks(a: readonly string[], b: readonly string[]): LineHunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (!n && !m) return [];
  if (!n || !m || n * m > MAX_DIFF_CELLS) return [{ a0: start, a1: endA, b0: start, b1: endB }];
  // lcs[i][j]: the longest common subsequence of a[start+i..endA) and b[start+j..endB).
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * width + j + 1]! + 1 : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  const hunks: LineHunk[] = [];
  let open: LineHunk | undefined;
  let i = 0;
  let j = 0;
  const differ = (): LineHunk => (open ??= { a0: start + i, a1: start + i, b0: start + j, b1: start + j });
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      if (open) hunks.push(open);
      open = undefined;
      i++;
      j++;
    } else if (j < m && (i === n || lcs[i * width + j + 1]! >= lcs[(i + 1) * width + j]!)) {
      differ().b1 = start + ++j;
    } else {
      differ().a1 = start + ++i;
    }
  }
  if (open) hunks.push(open);
  return hunks;
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

type JsxNode = ts.JsxElement | ts.JsxSelfClosingElement;

/** Every JSX element of `text`, in source order (document order of their `<`). */
function jsxElements(text: string, file: string): { sf: ts.SourceFile; nodes: JsxNode[] } {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, scriptKind(file));
  const nodes: JsxNode[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { sf, nodes };
}

/** An element of one text: where it is and what its source is. */
export interface ElementPlace {
  /** 0-based line and column of its `<`. */
  line: number;
  column: number;
  /** 0-based line of its last character, and the column right after it. */
  endLine: number;
  endColumn: number;
  /** Its whole source, from `<` to the end of its closing tag. */
  source: string;
  /** Its own opening tag (the whole element, when it closes itself). */
  opening: string;
  /** Its source with the opening tag of every element inside it left out: what is the element's own. */
  own: string;
  /** Which of the elements with exactly this source it is (0-based), and how many there are. */
  nth: number;
  of: number;
}

/**
 * The element at `line`[:`column`] (1-based) of `text`: the one whose `<` is exactly there or,
 * without a column, the first that starts on that line. Undefined when there is none.
 */
export function elementAt(text: string, file: string, line: number, column?: number): ElementPlace | undefined {
  const { sf, nodes } = jsxElements(text, file);
  let found: JsxNode | undefined;
  for (const node of nodes) {
    const at = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    if (at.line !== line - 1) continue;
    if (column === undefined || at.character === column - 1) {
      found = node;
      break;
    }
  }
  return found ? placeOf(sf, nodes, found) : undefined;
}

const openingOf = (node: JsxNode): ts.Node => (ts.isJsxElement(node) ? node.openingElement : node);

function placeOf(sf: ts.SourceFile, nodes: readonly JsxNode[], node: JsxNode): ElementPlace {
  const source = node.getText(sf);
  const same = nodes.filter((n) => n.getText(sf) === source);
  const start = node.getStart(sf);
  const at = sf.getLineAndCharacterOfPosition(start);
  const end = sf.getLineAndCharacterOfPosition(node.end);
  // The opening tags of the elements inside it, outermost first; one inside another's attributes goes with it.
  let own = "";
  let from = start;
  for (const inner of nodes) {
    const tag = openingOf(inner);
    const a = tag.getStart(sf);
    if (inner === node || a < from || tag.end > node.end) continue;
    own += `${sf.text.slice(from, a)}<>`;
    from = tag.end;
  }
  own += sf.text.slice(from, node.end);
  return {
    line: at.line,
    column: at.character,
    endLine: end.line,
    endColumn: end.character,
    source,
    opening: openingOf(node).getText(sf),
    own,
    nth: same.indexOf(node),
    of: same.length,
  };
}

/**
 * Find `was` (an element of an earlier text of the file) in `text`: the element with the same
 * source and the same place among the elements with that source. Undefined when `text` has a
 * different number of them: one was added, removed or edited, and they cannot be told apart.
 */
export function relocate(was: ElementPlace, text: string, file: string): ElementPlace | undefined {
  const { sf, nodes } = jsxElements(text, file);
  const same = nodes.filter((n) => n.getText(sf) === was.source);
  if (same.length !== was.of) return undefined;
  return placeOf(sf, nodes, same[was.nth]!);
}

/**
 * Where the element at `line`:`column` (1-based) of `before` is in `now` (#444: the check pass's retry, after the
 * agent's first write may have moved it, by a line added above it, and changed it). The element with the same source
 * ({@link relocate}); else, when the write changed it too, the one with the same tag at the same place among that tag's
 * elements, if their number did not change. Undefined when it cannot be told: the caller keeps the old place.
 */
export function findMoved(before: string, now: string, file: string, line: number, column?: number): { line: number; column: number } | undefined {
  const was = elementAt(before, file, line, column);
  if (!was) return undefined;
  const same = relocate(was, now, file);
  if (same) return { line: same.line + 1, column: same.column + 1 };
  const a = jsxElements(before, file);
  const b = jsxElements(now, file);
  const tag = (sf: ts.SourceFile, n: JsxNode) => (ts.isJsxElement(n) ? n.openingElement : n).tagName.getText(sf);
  const node = a.nodes.find((n) => {
    const at = a.sf.getLineAndCharacterOfPosition(n.getStart(a.sf));
    return at.line === was.line && at.character === was.column;
  });
  if (!node) return undefined;
  const name = tag(a.sf, node);
  const olds = a.nodes.filter((n) => tag(a.sf, n) === name);
  const news = b.nodes.filter((n) => tag(b.sf, n) === name);
  if (olds.length !== news.length) return undefined;
  const at = b.sf.getLineAndCharacterOfPosition(news[olds.indexOf(node)]!.getStart(b.sf));
  return { line: at.line + 1, column: at.character + 1 };
}

/** One `import` declaration of a text. */
interface ImportDecl {
  /** Its whole source. */
  text: string;
  /** 0-based first and last line. */
  first: number;
  last: number;
  /** Everything but its named specifiers: `import type? Default? * as ns? from "source" with {...}`. */
  shape: string;
  /** Its named specifiers, as written (`a`, `b as c`, `type T`). */
  names: string[];
}

function importsOf(text: string, file: string): ImportDecl[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, scriptKind(file));
  const squash = (x: string) => x.replace(/\s+/g, " ").trim();
  const out: ImportDecl[] = [];
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st)) continue;
    const clause = st.importClause;
    const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings : undefined;
    const names = named ? named.elements.map((e) => squash(e.getText(sf))) : [];
    const src = st.getText(sf);
    // The declaration with its `{ ... }` list cut out: the rest must stay exactly as it was.
    const shape = named ? squash(src.slice(0, named.getStart(sf) - st.getStart(sf)) + "{}" + src.slice(named.end - st.getStart(sf))) : squash(src);
    out.push({ text: src, first: sf.getLineAndCharacterOfPosition(st.getStart(sf)).line, last: sf.getLineAndCharacterOfPosition(st.end).line, shape, names });
  }
  return out;
}

/**
 * True when the only difference between the imports of `before` and of `after` is additions: every
 * import declaration that was there is still there byte for byte, or has only gained named
 * specifiers (same source, same everything else, every old specifier still there), and the rest
 * are new declarations. A changed source, a removed import or a removed specifier is not that.
 */
export function importsOnlyAdded(before: string, after: string, file: string): boolean {
  const left = importsOf(after, file);
  for (const was of importsOf(before, file)) {
    let at = left.findIndex((d) => d.text === was.text);
    if (at < 0) at = left.findIndex((d) => was.names.length > 0 && d.shape === was.shape && was.names.every((n) => d.names.includes(n)));
    if (at < 0) return false;
    left.splice(at, 1);
  }
  return true;
}

/** A hunk all of whose lines, old and new, are lines of import declarations (or blank lines between them). */
function onImports(hunk: LineHunk, a: readonly string[], b: readonly string[], before: readonly ImportDecl[], after: readonly ImportDecl[]): boolean {
  const covered = (lines: readonly string[], from: number, to: number, decls: readonly ImportDecl[]) => {
    for (let i = from; i < to; i++) if (lines[i]!.trim() && !decls.some((d) => i >= d.first && i <= d.last)) return false;
    return true;
  };
  return covered(a, hunk.a0, hunk.a1, before) && covered(b, hunk.b0, hunk.b1, after);
}

/** True when `hunk` is inside the old lines `[first, last]`: it changes some of them, or adds lines between them. */
function inside(hunk: LineHunk, first: number, last: number): boolean {
  if (hunk.a1 > hunk.a0) return hunk.a0 >= first && hunk.a1 <= last + 1;
  return hunk.a0 > first && hunk.a0 <= last;
}

/**
 * The agent's contribution `before` → `after` as hunks, and the selected elements as they are in
 * `before`: the hunks that are not a change to one of those elements itself, nor an added import
 * (`importsOnlyAdded`; a changed or removed import is a hunk like any other).
 * A hunk counts for an element when it is inside the element's source and the element is still
 * there afterwards, with the same text before and after it on its lines, and what changed is its
 * own (its opening tag, its text, its children), not only the opening tag of an element inside it.
 */
export function strayHunks(before: string, after: string, file: string, elements: readonly ElementPlace[]): LineHunk[] {
  const a = before.split(LINES);
  const b = after.split(LINES);
  const hunks = lineHunks(a, b);
  const ok = new Set<LineHunk>();
  for (const el of elements) {
    const mine = hunks.filter((h) => inside(h, el.line, el.endLine));
    if (!mine.length) continue;
    const delta = (hs: readonly LineHunk[]) => hs.reduce((d, h) => d + (h.b1 - h.b0) - (h.a1 - h.a0), 0);
    const shift = delta(hunks.filter((h) => !mine.includes(h) && h.a1 <= el.line));
    const now = elementAt(after, file, el.line + shift + 1, el.column + 1);
    if (!now || now.endLine !== el.endLine + shift + delta(mine)) continue;
    if (a[el.line]!.slice(0, el.column) !== b[now.line]!.slice(0, now.column)) continue;
    if (a[el.endLine]!.slice(el.endColumn) !== b[now.endLine]!.slice(now.endColumn)) continue;
    if (now.opening === el.opening && now.own === el.own) continue; // only an element inside it changed
    for (const h of mine) ok.add(h);
  }
  const rest = hunks.filter((h) => !ok.has(h));
  if (!rest.length) return rest;
  // Import lines: only when all that happened to the file's imports is that some were added.
  if (!importsOnlyAdded(before, after, file)) return rest;
  const was = importsOf(before, file);
  const now = importsOf(after, file);
  return rest.filter((h) => !onImports(h, a, b, was, now));
}

/** Why an edit was refused. */
export interface LandingRefusal {
  /** The file the refusal is about, root-relative. */
  file: string;
  /**
   * `unidentified`: a selected element could not be found again in the changed file (it was edited,
   * removed, or it has a twin and their number changed). `missed`: the agent's change is not (only)
   * on the selected elements. `elsewhere`: the agent changed another file.
   */
  why: "unidentified" | "missed" | "elsewhere";
}

/** What changed under an accepted edit that is not the agent's (#1595). */
export interface LandingSplit {
  /** Root-relative file the agent wrote → what it held right before the agent's first write (null: it did not exist). */
  before: Map<string, string | null>;
  /** Root-relative file the agent wrote and someone changed again afterwards → what it held after the agent's last write. */
  after: Map<string, string>;
  /** Selected files that only someone else changed: not part of the agent's edit at all. */
  outside: string[];
}

type Writer = "agent" | "other" | "unknown";

interface Watched {
  rel: string;
  abs: string;
  targets: SourceLocation[];
  /** Every text the file had, in order; `texts[0]` is BASE. Null: the file was not there. */
  texts: Array<string | null>;
  /** `by[i]`: who wrote `texts[i]` (`by[0]` is unused). */
  by: Writer[];
  /** `beforeWrite` was called for it at least once: its adapter says what it writes. */
  announced: boolean;
  /** When a write was announced whose text has not been seen yet (ms since the epoch); 0: none. */
  pending: number;
  /** `stat` of the file when it was last read. */
  seen: string;
  /** The read that is waiting for the file to be quiet. */
  settling?: ReturnType<typeof setTimeout>;
  /**
   * An announced write of the agent was read half-way (the file empty, #1761), and the file's inode
   * then: a text after the agent's cannot be told from that write's second step, and a text in a
   * file with another inode (a save that replaced the file) is not that write.
   */
  halfway?: string;
  /** How many texts the file had kept when it was first read half-way (`halfway`). */
  halfwayAt?: number;
  /**
   * #1780: what the agent's awaited write will leave in the file, as its adapter reported it
   * (compared as `exactText` makes it), and how many texts the file had kept when it was announced.
   */
  expect?: { text?: string; hash?: string; hooks?: boolean };
  expectFrom?: number;
  /**
   * #1780: the agent's expected text was seen, and its tool call has not finished (`afterWrite`):
   * its own hooks may still rewrite the file, and what they write is the agent's.
   */
  hooksOpen?: boolean;
  /** #1780: when the hook window closes at the latest (ms since the epoch), and the agent's text as a formatter sees it (`formatShape`). */
  hooksUntil?: number;
  hookTokens?: string | undefined;
  /** #1780: the first text index after an announced write whose exact text never showed while other texts did. */
  unmatchedAt?: number;
  /** #1780: `exact[i]`: `texts[i]` is exactly what the agent's adapter said it would write. */
  exact: boolean[];
}

/**
 * A text as an agent's reported write is compared (#1780): line endings made `\n` and trailing
 * newlines left out, so that an editor's or a tool's newline handling (CRLF files, a final newline
 * added or kept) does not make the agent's own text look like someone else's. Every other difference
 * counts.
 */
export function exactText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
}
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * JSX text as JSX itself reads it (React and Babel): each line trimmed (the first only at its end,
 * the last only at its start), lines that are left empty dropped, the rest joined by one space.
 * So a formatter that wraps or re-indents JSX text changes nothing here, and a change of a word or
 * of a space inside a line does.
 */
function jsxTextValue(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  const kept: string[] = [];
  lines.forEach((line, i) => {
    let l = line;
    if (i > 0) l = l.replace(/^[ \t]+/, "");
    if (i < lines.length - 1) l = l.replace(/[ \t]+$/, "");
    if (l) kept.push(l);
  });
  return kept.join(" ");
}

/**
 * `text` as a formatter sees it (#1780): its syntax tree, written out as node kinds in order, with
 * identifier names, literal values (strings by value, so quote style does not count; numbers by
 * value; template heads, middles and tails by their exact raw text), JSX text by JSX's own whitespace
 * rules, `let`/`const`, and the words of every comment, in order. Whitespace, line breaks, quote
 * style, semicolons and trailing commas are not in a tree, and a parenthesised expression is written
 * as what it holds: the tree around it already says how it groups, so `(a)` and `a` read the same,
 * and `(1 + 2) * 3` and `1 + 2 * 3` do not. Two texts with the same result differ only in what a
 * formatter like Prettier changes. The order counts: imports put in another order are a change of
 * their own (an organize-imports step), not a formatter's. Undefined when the text does not parse:
 * that is never taken for a formatter's output.
 */
export function formatShape(text: string, file: string): string | undefined {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  if ((sf as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length) return undefined;
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isParenthesizedExpression(node)) return visit(node.expression);
    if (ts.isParenthesizedTypeNode(node)) return visit(node.type);
    if (node.kind === ts.SyntaxKind.EmptyStatement) return;
    if (ts.isJsxText(node)) {
      const value = jsxTextValue(node.text);
      if (value) out.push(`JsxText:${value}`);
      return;
    }
    let item = ts.SyntaxKind[node.kind]!;
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) item += `:${node.text}`;
    else if (ts.isStringLiteral(node)) item += `:${node.text}`;
    else if (ts.isNumericLiteral(node)) item += `:${Number(node.text)}`;
    else if (ts.isBigIntLiteral(node) || ts.isRegularExpressionLiteral(node)) item += `:${node.text}`;
    else if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))
      item += `:${node.rawText ?? node.text}`;
    else if (ts.isVariableDeclarationList(node))
      item += `:${node.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const | ts.NodeFlags.Using | ts.NodeFlags.AwaitUsing)}`;
    out.push(item);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  // Comments are content: a formatter moves them, it does not rewrite them.
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, sf.languageVariant, text);
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      out.push(
        `Comment:${scanner
          .getTokenText()
          .replace(/^\/[/*]|\*\/$/g, "")
          .split(/\s+/)
          .filter(Boolean)
          .join(" ")}`,
      );
    }
  }
  return out.join("\u0000");
}

/** The non-blank lines of `text`, counted. */
function lineCounts(text: string | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of (text ?? "").split(LINES)) if (line.trim()) out.set(line, (out.get(line) ?? 0) + 1);
  return out;
}

/** How many non-blank lines of `from` are not in `to` (as many times), less those in `allowed`. */
function droppedLines(from: string | null, to: string | null, allowed: Map<string, number>): number {
  const left = lineCounts(to);
  let n = 0;
  for (const [line, count] of lineCounts(from)) {
    const gone = count - (left.get(line) ?? 0) - (allowed.get(line) ?? 0);
    if (gone > 0) n += gone;
  }
  return n;
}

function read(abs: string): string | null {
  try {
    return readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

function stamp(abs: string): string {
  try {
    const s = statSync(abs, { bigint: true });
    return `${s.mtimeNs}:${s.size}:${s.ino}`;
  } catch {
    return "";
  }
}

const norm = (file: string) => file.replace(/\\/g, "/").replace(/^\.\//, "");

/**
 * The line of the selected element as the agent's context shows it, or undefined when the
 * context carries no source around it.
 */
function shownLine(source: string | undefined, startLine: number | undefined, line: number): string | undefined {
  if (source === undefined) return undefined;
  return source.split(LINES)[line - (startLine ?? 1)];
}

/** `ours` with the change `base` → `theirs` merged in (`git merge-file`); undefined when they conflict or git fails. */
async function merge(ours: string, base: string, theirs: string): Promise<string | undefined> {
  const dir = await mkdtemp(join(tmpdir(), "inspa-landing-"));
  try {
    await Promise.all([writeFile(join(dir, "ours"), ours), writeFile(join(dir, "base"), base), writeFile(join(dir, "theirs"), theirs)]);
    return await new Promise<string | undefined>((done) => {
      execFile("git", ["merge-file", "-p", "ours", "base", "theirs"], { cwd: dir, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) =>
        done(err ? undefined : stdout),
      );
    });
  } catch {
    return undefined;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What `verify` found. */
export interface LandingVerdict {
  /** Set when the edit must be undone (`restore`) and failed. */
  refusal?: LandingRefusal;
  /** Set when the edit stands and something in it is not the agent's. */
  split?: LandingSplit;
  /**
   * Selected files an agent that cannot announce its writes also changed outside the selected
   * elements, with nothing of someone else's seen. The edit stands; the designer is told.
   */
  alsoChanged?: string[];
}

/** See the top of this file. */
export class LandingGuard {
  private readonly watched = new Map<string, Watched>();
  /** Files that are not a selected element's: root-relative file → its text right before the agent's first announced write. */
  private readonly pre = new Map<string, string | null>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly watchers: FSWatcher[] = [];

  /**
   * Keep the text of every selected element's file and start looking at them. Call right after
   * the contexts were built, and `stop` (or `verify`) when the run is over. Throws
   * `LandingStartError` when a file no longer has, at a selected line, the line its context
   * shows the agent: it changed in between.
   */
  constructor(
    private readonly root: string,
    contexts: readonly EditContext[],
    pollMs = POLL_MS,
  ) {
    for (const context of contexts) {
      const shown: Array<[SourceLocation, string | undefined]> = [
        [context.target, shownLine(context.surroundingSource, context.surroundingStartLine, context.target.line)],
        ...(context.also ?? []).map((a): [SourceLocation, string | undefined] => [
          a.target,
          shownLine(a.surroundingSource, a.surroundingStartLine, a.target.line),
        ]),
      ];
      for (const [target, line] of shown) {
        let at: { abs: string; rel: string };
        try {
          at = resolveInside(root, target.file);
        } catch {
          continue;
        }
        let w = this.watched.get(at.rel);
        if (!w) {
          const seen = stamp(at.abs);
          const start = read(at.abs);
          if (start === null) continue; // not a file to hold an element in
          w = { rel: at.rel, abs: at.abs, targets: [], texts: [start], by: ["other"], announced: false, pending: 0, seen, exact: [false] };
          this.watched.set(at.rel, w);
        }
        if (line !== undefined && w.texts[0]!.split(LINES)[target.line - 1] !== line) throw new LandingStartError(at.rel);
        w.targets.push(target);
      }
    }
    if (this.watched.size && pollMs > 0) {
      // The platform's change notification on each file's folder (a save often replaces the file, so the
      // file itself cannot be watched): every text is read as soon as the write is reported. The
      // look every `pollMs` stays as the backstop for a platform or folder that reports nothing.
      for (const dir of new Set([...this.watched.values()].map((w) => dirname(w.abs)))) {
        try {
          const watcher = watch(dir, { persistent: false }, (_event, name) => {
            for (const w of this.watched.values()) {
              if (dirname(w.abs) === dir && (!name || name === basename(w.abs))) this.soon(w);
            }
          });
          watcher.on("error", () => undefined);
          this.watchers.push(watcher);
        } catch {
          // no notifications here: the poll below still looks
        }
      }
      this.timer = setInterval(() => {
        for (const w of this.watched.values()) {
          if (!w.settling && stamp(w.abs) !== w.seen) this.soon(w);
        }
      }, pollMs);
      this.timer.unref?.();
    }
  }

  /** Stop looking at the files. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const w of this.watchers.splice(0)) w.close();
    for (const w of this.watched.values()) {
      clearTimeout(w.settling);
      delete w.settling;
    }
  }

  /** The selected elements' files, root-relative. */
  get files(): string[] {
    return [...this.watched.keys()];
  }

  /** A change of `w` was reported: read it once it has been quiet for `SETTLE_MS`. */
  private soon(w: Watched): void {
    clearTimeout(w.settling);
    w.settling = setTimeout(() => this.look(w, false), SETTLE_MS);
    w.settling.unref?.();
  }

  /**
   * Read `w` now and keep its text when it is a new one. `final`: the read the agent's
   * announcement, its report or the end of the run asks for; otherwise one after a reported change.
   */
  private look(w: Watched, final = true): void {
    clearTimeout(w.settling);
    delete w.settling;
    const was = w.seen.split(":")[2] ?? "";
    w.seen = stamp(w.abs);
    const ino = w.seen.split(":")[2] ?? "";
    const text = read(w.abs);
    if (text === w.texts[w.texts.length - 1]) return;
    // #1780: the agent's tool call is still running after its write, and its hooks (a formatter) may
    // rewrite the file. A text is the agent's then only if a formatter could have made it from the
    // agent's own text (`formatShape`); anything else is someone else's. The window closes on the
    // adapter's signal (`afterWrite`), after `HOOK_WINDOW_MS`, or at the end of the run.
    if (w.hooksOpen && Date.now() > (w.hooksUntil ?? 0)) w.hooksOpen = false;
    if (w.hooksOpen) {
      const shape = typeof text === "string" ? formatShape(text, w.rel) : undefined;
      const formatted = shape !== undefined && shape === w.hookTokens;
      w.texts.push(text);
      w.by.push(formatted ? "agent" : "other");
      w.exact.push(formatted);
      if (typeof text === "string" && !formatted) this.keepSave(w.rel, text);
      return;
    }
    // #1780: the adapter said what its agent will write: that text is the agent's, and no other.
    if (w.expect && w.pending > 0) {
      const exp = w.expect;
      if (typeof text === "string" && (exp.text !== undefined ? exactText(text) === exp.text : sha256(exactText(text)) === exp.hash)) {
        w.texts.push(text);
        w.by.push("agent");
        w.exact.push(true);
        w.pending = 0;
        if (exp.hooks) {
          w.hooksOpen = true;
          w.hooksUntil = Date.now() + HOOK_WINDOW_MS;
          w.hookTokens = formatShape(text, w.rel);
        }
        delete w.expect;
        delete w.expectFrom;
        return;
      }
      // Still being written (empty, or the start of the expected text): wait for the rest.
      if (!final && (text === "" || (typeof text === "string" && exp.text !== undefined && exp.text.startsWith(exactText(text))))) return;
      // Anything else is someone else's, whenever it lands; the agent's write is still awaited.
      w.texts.push(text);
      w.by.push("other");
      w.exact.push(false);
      if (typeof text === "string") this.keepSave(w.rel, text);
      return;
    }
    // An announced write shows at once; one that never came (the tool failed) is not waited for forever.
    const agent = w.pending > 0 && Date.now() - w.pending < ANNOUNCED_MS;
    // #1761: the file found empty while the agent's write is awaited is that write caught half-way
    // (emptied, then filled). It is not a text, and the wait goes on: the next non-empty text is the write.
    if (agent && !final && text === "") {
      w.halfway = ino;
      w.halfwayAt ??= w.texts.length;
      return;
    }
    // #365: the same for a write nobody announced (a silent agent's, someone else's save): a plain
    // `writeFile` empties the file in place and then fills it, and under load the gap outlasts
    // `SETTLE_MS`. The file found empty in the same inode is not a text of its own; the fill is read on
    // its own change (or the poll), and a file that stays empty is kept by the final look. An empty
    // file in another inode was written whole (a save by rename), and is a text like any other.
    if (!final && text === "" && ino === was) return;
    w.texts.push(text);
    w.exact.push(false);
    // ... unless that text is in a file that replaced the one being filled (a save by rename): not the write.
    const replaced = agent && w.halfway !== undefined && ino !== w.halfway;
    const by: Writer = agent && !replaced ? "agent" : w.announced ? "other" : "unknown";
    w.by.push(by);
    if (!replaced) w.pending = 0;
    // #1761: a text that is not surely the agent's is copied as it is read, so that a save the agent's
    // own write destroys later is still there (`saves`): someone else's, nobody's yet, or any after a half-way read.
    if (typeof text === "string" && (by !== "agent" || w.halfway !== undefined)) this.keepSave(w.rel, text);
  }

  /** Copy `text` of `rel` to `.inspa/recovered/<time>/saves/<n>/<rel>` (best effort). */
  private keepSave(rel: string, text: string): void {
    const dir = this.recoveredDir();
    if (!dir) return;
    try {
      const n = `${++this.savesMade}`;
      const abs = join(dir.abs, "saves", n, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text, "utf8");
      this.saves.push([dir.rel, "saves", n, rel].join("/"));
    } catch {
      // a copy that cannot be made is not a reason to stop looking
    }
  }

  /**
   * `RunOptions.beforeWrite`: the agent is about to write `file` (absolute, or relative to the
   * root). What the file holds now is not the agent's; the next text it gets is.
   */
  readonly beforeWrite = (file: string, expect?: WriteExpectation): void => {
    let at: { abs: string; rel: string };
    try {
      at = resolveInside(this.root, file);
    } catch {
      return;
    }
    const w = this.watched.get(at.rel);
    if (!w) {
      if (!this.pre.has(at.rel)) this.pre.set(at.rel, read(at.abs));
      return;
    }
    this.look(w);
    w.hooksOpen = false; // a new write: the last tool call is over
    // Everything it got before its first announced write was someone else's.
    if (!w.announced) w.by = w.by.map((b) => (b === "unknown" ? "other" : b));
    w.announced = true;
    // #1780: an earlier write it said it would make, whose text never showed while other texts did:
    // a save landed with it, and which text is whose cannot be told.
    if (w.expect && w.pending > 0 && w.expectFrom !== undefined && w.texts.length > w.expectFrom) w.unmatchedAt ??= w.expectFrom;
    w.pending = Date.now();
    // What it will leave in the file, unless that was worked out from a text the file no longer holds.
    const now = w.texts[w.texts.length - 1];
    const trusted =
      expect &&
      (expect.text !== undefined || !!expect.hash) &&
      (expect.base === undefined || (typeof now === "string" && exactText(expect.base) === exactText(now)));
    if (trusted) {
      w.expect = {
        ...(expect.text !== undefined ? { text: exactText(expect.text) } : { hash: expect.hash!.toLowerCase() }),
        ...(expect.hooks ? { hooks: true } : {}),
      };
      w.expectFrom = w.texts.length;
    } else {
      delete w.expect;
      delete w.expectFrom;
    }
  };

  /**
   * `RunOptions.afterWrite` (#1780): the tool call that wrote `file` has finished, its hooks included.
   * What the file holds now is still that call's; anything after it is someone else's.
   */
  readonly afterWrite = (file: string): void => {
    let rel: string;
    try {
      rel = resolveInside(this.root, file).rel;
    } catch {
      return;
    }
    const w = this.watched.get(rel);
    if (!w) return;
    this.look(w);
    w.hooksOpen = false;
  };

  /**
   * The agent reports that it wrote `file` (a `file-changed` event). For a file whose adapter
   * never announces a write: of the texts it got since the last report, the last is the agent's.
   */
  readonly wrote = (file: string): void => {
    const w = this.watched.get(norm(file));
    if (!w || w.announced) return;
    this.look(w);
    this.settle(w, true);
  };

  /** Say who wrote the texts of `w` that nobody has been named for: the last is the agent's when `agent`. */
  private settle(w: Watched, agent: boolean): void {
    const last = w.by.lastIndexOf("unknown");
    w.by = w.by.map((b, i) => (b !== "unknown" ? b : agent && i === last ? "agent" : "other"));
  }

  /** True when the adapter announced a write to `file` (root-relative). */
  announced(file: string): boolean {
    const rel = norm(file);
    return this.pre.has(rel) || !!this.watched.get(rel)?.announced;
  }

  /**
   * After the run: does the agent's change stand? `said`: the files the agent says it changed
   * (its `file-changed` events and its result), root-relative. `baseOf`: what files that are not
   * a selected element's held before the edit (undefined: not known), to see whether one the
   * agent wrote had changed under the run too. `announces`: the run called `beforeWrite` before
   * every write it made (`EditResult.announced`), so a change it did not announce is not its own.
   */
  async verify(
    said: Iterable<string> = [],
    baseOf?: (files: string[]) => Promise<Map<string, string | null | undefined>>,
    announces = false,
  ): Promise<LandingVerdict> {
    this.stop();
    const wrote = new Set([...said].map(norm));
    for (const w of this.watched.values()) {
      this.look(w);
      if (w.announced) continue;
      const open = w.by.filter((b) => b === "unknown").length;
      if (!open) continue;
      // Texts nobody was named for. An adapter that announces every write did not write them.
      if (announces || w.by.includes("agent")) this.settle(w, false);
      // The agent says it wrote this file (in its result only): its write is the last of them.
      else if (wrote.has(w.rel)) this.settle(w, true);
      // It says nothing of this file. One change, and no word of any other file either: it may be an
      // agent that does not report (a shell command), and it is its change, as it always was.
      // Otherwise it is someone else's: an agent that names other files would have named this one, and
      // of several changes none can be shown to be the agent's, so none is ever undone.
      else this.settle(w, open === 1 && !wrote.size && !this.pre.size);
    }
    const all = [...this.watched.values()];
    const first = (w: Watched) => w.by.indexOf("agent", 1);
    const last = (w: Watched) => w.by.lastIndexOf("agent");
    const others = (w: Watched) => w.by.some((b, i) => i > 0 && b === "other");
    /** Someone else wrote it before the agent's last write to it. */
    const under = (w: Watched) => w.by.some((b, i) => i > 0 && b === "other" && i < last(w));
    const elsewhere = [...new Set([...this.pre.keys(), ...wrote])].filter((f) => !this.watched.has(f));
    const agentWrote = elsewhere.length > 0 || all.some((w) => first(w) > 0);

    // A file that is not a selected element's, written by the agent after someone else changed it.
    let staleElsewhere: string | undefined;
    if (this.pre.size && baseOf) {
      const base = await baseOf([...this.pre.keys()]).catch(() => new Map<string, string | null | undefined>());
      // Line endings do not count: HEAD holds LF where a Windows checkout (core.autocrlf) holds CRLF on disk, and that
      // difference alone made every edit of a file outside the selection look like someone else's save.
      const lf = (t: string | null | undefined) => (typeof t === "string" ? t.replace(/\r\n/g, "\n") : t);
      staleElsewhere = [...this.pre].find(([f, text]) => base.get(f) !== undefined && lf(base.get(f)) !== lf(text))?.[0];
    }
    const strict = staleElsewhere !== undefined || all.some((w) => under(w) || (first(w) < 0 && others(w) && agentWrote));
    // #1761: the agent's write was read half-way, and a text came after it: which of the two is the
    // agent's cannot be told. The edit is not accepted (and `restore` writes nothing back to it).
    const unsure = all.find((w) => this.unsure(w));
    if (unsure) return { refusal: { file: unsure.rel, why: "unidentified" } };

    if (strict) {
      if (elsewhere.length) return { refusal: { file: staleElsewhere ?? elsewhere[0]!, why: "elsewhere" } };
      for (const w of all) {
        const now = w.texts[w.texts.length - 1];
        const p = first(w) > 0 ? w.texts[first(w) - 1] : now;
        const result = first(w) > 0 ? w.texts[last(w)] : now;
        if (p === now && first(w) < 0 && !others(w)) continue; // nobody touched it
        if (p === null || p === undefined || result === null || result === undefined) return { refusal: { file: w.rel, why: "unidentified" } };
        const places: ElementPlace[] = [];
        for (const target of w.targets) {
          const was = elementAt(w.texts[0]!, w.rel, target.line, target.column);
          if (!was) continue; // not an element: nothing the agent's change could be held to
          const at = relocate(was, p, w.rel);
          if (!at) return { refusal: { file: w.rel, why: "unidentified" } };
          places.push(at);
        }
        if (first(w) > 0 && strayHunks(p, result, w.rel, places).length) return { refusal: { file: w.rel, why: "missed" } };
      }
    }

    // An agent that cannot announce its writes, and nothing of someone else's seen: its edit stands
    // as it always did. When it also changed the file outside the selected elements, the edit says
    // so (`alsoChanged`): a save made in the same instant as its write would be in there unseen.
    const alsoChanged: string[] = [];
    if (!announces) {
      for (const w of all) {
        if (w.announced || first(w) < 0) continue;
        const p = w.texts[first(w) - 1];
        const result = w.texts[last(w)];
        if (typeof p !== "string" || typeof result !== "string") continue;
        const places: ElementPlace[] = [];
        for (const target of w.targets) {
          const was = elementAt(w.texts[0]!, w.rel, target.line, target.column);
          const at = was && relocate(was, p, w.rel);
          if (at) places.push(at);
        }
        if (strayHunks(p, result, w.rel, places).length) alsoChanged.push(w.rel);
      }
    }
    const marked = alsoChanged.length ? { alsoChanged } : {};

    const changed = all.filter((w) => others(w));
    if (!changed.length) return marked;
    const split: LandingSplit = { before: new Map(this.pre), after: new Map(), outside: [] };
    for (const w of all) {
      if (first(w) < 0) {
        if (others(w)) split.outside.push(w.rel);
        continue;
      }
      split.before.set(w.rel, w.texts[first(w) - 1]!);
      const result = w.texts[last(w)];
      if (last(w) < w.texts.length - 1 && typeof result === "string") split.after.set(w.rel, result);
    }
    return { ...marked, split };
  }

  /**
   * The agent's write to `w` was read half-way, and some text since then is not the agent's (#1761):
   * someone saved while the agent was writing, and which text is whose cannot be told.
   */
  private unsure(w: Watched): boolean {
    return this.unsureFrom(w) !== undefined;
  }

  /** Where the texts that cannot be told apart begin (see `unsure`), or undefined. */
  private unsureFrom(w: Watched): number | undefined {
    // #1780: the agent said exactly what it would write, that text never showed, and other texts did.
    const unmatched = w.unmatchedAt ?? (w.expect && w.pending > 0 && w.expectFrom !== undefined && w.texts.length > w.expectFrom ? w.expectFrom : undefined);
    if (unmatched !== undefined) return unmatched;
    if (w.halfwayAt !== undefined && w.by.slice(w.halfwayAt).some((b) => b !== "agent")) return w.halfwayAt;
    return undefined;
  }

  /**
   * Undo the agent's change after a refusal: every file it wrote goes back to the text it had
   * right before the agent's first write (a file that did not exist is removed). A selected file
   * someone saved again after the agent's last write keeps that later change, merged onto it; if
   * that cannot be merged the file is left as they saved it. Files the agent changed without
   * Inspa knowing what they held are the caller's to put back.
   *
   * Loss-proof whatever the attribution (#1761): right before any write, what the file holds is
   * copied to `.inspa/recovered/<time>/<file>` (`backups`). A file left as it is keeps a copy of
   * what it held before the agent wrote (`kept`, `failed`); so does a file whose agent write was
   * read half-way with a text after it, which is not written at all. A file put back that lost a
   * line that was on disk and that no write attributed to the agent added is in `kept` too, with
   * `dropped`. `kept` empty: everything is exactly back, and only then is the edit "undone".
   */
  async restore(): Promise<UndoReport> {
    const restored: string[] = [];
    const failed: string[] = [];
    const kept: NotRestored[] = [];
    const backups: Array<{ file: string; copy: string }> = [];
    const copyOf = async (file: string, text: string): Promise<string | undefined> => {
      const when = this.recoveredDir();
      if (!when) return undefined;
      try {
        const abs = join(when.abs, file);
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text, "utf8");
        return `${when.rel}/${file}`;
      } catch {
        return undefined;
      }
    };
    const fail = async (rel: string, text: string | null | undefined): Promise<void> => {
      failed.push(rel);
      if (text === null) return void kept.push({ file: rel, created: true });
      const copy = typeof text === "string" ? await copyOf(rel, text) : undefined;
      kept.push({ file: rel, ...(copy ? { copy } : {}) });
    };
    /** Write `text` to `rel`; `agents`: the lines the agent's announced writes added there, which the undo may take out. */
    const put = async (rel: string, text: string | null, agents: Map<string, number>, before: string | null | undefined, mixed = false): Promise<void> => {
      let abs: string;
      try {
        abs = resolveInside(this.root, rel).abs;
      } catch {
        return fail(rel, before);
      }
      const now = read(abs);
      if (now === text) return void restored.push(rel);
      // No copy, no write (#1761): what the file holds now is never written over unless it is kept first.
      if (now !== null) {
        const copy = await copyOf(rel, now);
        if (!copy) {
          failed.push(rel);
          kept.push({ file: rel, left: true });
          return;
        }
        backups.push({ file: rel, copy });
      }
      try {
        if (text === null) await rm(abs, { force: true });
        else {
          await mkdir(dirname(abs), { recursive: true });
          await writeFile(abs, text, "utf8");
        }
      } catch {
        return fail(rel, before);
      }
      restored.push(rel);
      const dropped = droppedLines(now, text, agents);
      if (dropped > 0) kept.push({ file: rel, dropped });
      else if (mixed && droppedLines(now, text, new Map()) > 0) kept.push({ file: rel, mixed: true });
    };
    // Files that are not a selected element's: what the agent announced it was about to write is its own.
    for (const [rel, text] of this.pre) {
      let now: string | null = null;
      try {
        now = read(resolveInside(this.root, rel).abs);
      } catch {
        // put() says it failed
      }
      const agents = new Map<string, number>();
      for (const [line, count] of lineCounts(now)) {
        const extra = count - (lineCounts(text).get(line) ?? 0);
        if (extra > 0) agents.set(line, extra);
      }
      await put(rel, text, agents, text);
    }
    for (const w of this.watched.values()) {
      if (this.unsure(w)) {
        // Which text is the agent's cannot be told: nothing is written; what it held before is kept.
        const before = w.texts[this.unsureFrom(w)! - 1];
        failed.push(w.rel);
        const copy = typeof before === "string" ? await copyOf(w.rel, before) : undefined;
        kept.push({ file: w.rel, unsure: true, ...(copy ? { copy } : {}) });
        continue;
      }
      const first = w.by.indexOf("agent", 1);
      if (first < 0) {
        restored.push(w.rel); // only someone else wrote it: it is theirs as it is
        continue;
      }
      const p = w.texts[first - 1]!;
      // The lines each write of the agent added: the undo may take those out, and no other.
      const agents = new Map<string, number>();
      for (let i = 1; i < w.texts.length; i++) {
        if (w.by[i] !== "agent") continue;
        const was = lineCounts(w.texts[i - 1]);
        for (const [line, count] of lineCounts(w.texts[i])) {
          const extra = count - (was.get(line) ?? 0);
          if (extra > 0) agents.set(line, (agents.get(line) ?? 0) + extra);
        }
      }
      // #1787: a text of the agent's that brought new lines into the file in more than one place at once
      // may be two writes read as one (a save in the same instant as the agent's write): not surely the
      // agent's alone. A place that only takes lines out, or puts back lines the file had before, is not counted.
      let mixed = false;
      const had = new Set<string>();
      for (let i = 0; i < w.texts.length && !mixed; i++) {
        const now = w.texts[i];
        const was = i > 0 ? w.texts[i - 1] : undefined;
        // #1780: a text that is exactly what the adapter said its agent would write is the agent's alone.
        if (i > 0 && w.by[i] === "agent" && !w.exact[i] && typeof was === "string" && typeof now === "string") {
          const lines = now.split(LINES);
          const fresh = lineHunks(was.split(LINES), lines).filter((h) => lines.slice(h.b0, h.b1).some((l) => l.trim() && !had.has(l)));
          mixed = fresh.length > 1;
        }
        for (const l of (now ?? "").split(LINES)) had.add(l);
      }
      const last = w.by.lastIndexOf("agent");
      const result = w.texts[last];
      const now = w.texts[w.texts.length - 1];
      if (last === w.texts.length - 1) await put(w.rel, p, agents, p, mixed);
      else if (typeof p === "string" && typeof result === "string" && typeof now === "string") {
        const merged = await merge(p, result, now);
        if (merged === undefined) await fail(w.rel, p);
        else await put(w.rel, merged, agents, p, mixed);
      } else await fail(w.rel, p);
    }
    return { restored: restored.sort(), failed: failed.sort(), kept: kept.sort((a, b) => a.file.localeCompare(b.file)), backups, saves: [...this.saves] };
  }

  /** Copies of texts that are not surely the agent's, root-relative (`keepSave`). */
  private readonly saves: string[] = [];
  private savesMade = 0;
  /** This edit's folder of copies, `.inspa/recovered/<time>`; null when it cannot be made. */
  private recovered?: { abs: string; rel: string } | null;

  /**
   * This edit's folder of copies, made (with `.inspa/`'s own `.gitignore`) the first time a copy is
   * needed; the oldest folders beyond `RECOVERED_KEEP` go then. Undefined when it cannot be made.
   */
  private recoveredDir(): { abs: string; rel: string } | undefined {
    if (this.recovered !== undefined) return this.recovered ?? undefined;
    try {
      const scratch = join(this.root, SCRATCH_DIR);
      mkdirSync(scratch, { recursive: true });
      const ignore = join(scratch, ".gitignore");
      if (read(ignore) !== SCRATCH_GITIGNORE) writeFileSync(ignore, SCRATCH_GITIGNORE, "utf8");
      const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${++recoveredCount}`;
      const abs = join(scratch, RECOVERED_DIR, name);
      mkdirSync(abs, { recursive: true });
      this.recovered = { abs, rel: [SCRATCH_DIR, RECOVERED_DIR, name].join("/") };
      prune(join(scratch, RECOVERED_DIR));
    } catch {
      this.recovered = null;
    }
    return this.recovered ?? undefined;
  }
}

/** Keep the newest `RECOVERED_KEEP` folders of copies in `dir` (their names start with the time). */
function prune(dir: string): void {
  try {
    const names = readdirSync(dir).sort();
    for (const name of names.slice(0, Math.max(0, names.length - RECOVERED_KEEP))) rmSync(join(dir, name), { recursive: true, force: true });
  } catch {
    // nothing to prune
  }
}

let recoveredCount = 0;

/** A selected file changed between building the agent's context and starting the agent. */
export class LandingStartError extends Error {
  constructor(readonly file: string) {
    super(FILE_CHANGED_AT_START_MESSAGE);
    this.name = "LandingStartError";
  }
}
