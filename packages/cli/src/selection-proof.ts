/**
 * The shared selection's proof (#1586): `GET /api/selection` (what the MCP `get_selection` tool
 * reads) never answers a location as the designer's selection after its file changed under it.
 *
 * A location is only true of one text of its file. The page drew the element from the text it
 * last loaded; when the file changes and the preview does not follow (a hot update that failed, an
 * agent's edit the page has not picked up), the same `file:line:column` names other code. So each
 * location of a shared selection is bound, when the UI shares it, to the text of its file then, the
 * way an edit's location is (#1422, core's source-resolve.ts):
 *   - the token the page made for it, when it sends one (a project without the build plugin): held
 *     to the file by `resolveSource`, so a page that was already behind is caught here;
 *   - otherwise the token of the file as it is now, which must have a JSX tag at that line and
 *     column (a build plugin's stamp points at the element's `<`), and must be the text the page
 *     says its stamps are true of when it says so (`revs`: the build plugin's modules record it).
 *
 * The page shares the selection again whenever it moves on to a new text of a file (a hot update
 * it applied: an agent's edit, a save; the overlay's `inspa:selection-proof`), with the proof of
 * that text, and is held to it the same way: so an edit the preview shows keeps the selection, and
 * one it does not (a failed hot update) leaves it refused.
 *
 * Every read proves it again (`proveHeld`): the file must be a text the location was proven
 * against, with a JSX tag at its place; the reader resolves the token made for it with `resolveSource`. The texts it was proven against are
 * the one it was shared against and each one an Inspa edit made from one of those in place, by the
 * rule that gives an edited location its new token (`sameElementAfter`, core's `tokensAfter`):
 * a designer who tweaks the selected element in the Inspector still has it selected. Any other
 * change to the file (an agent's edit, a save in an editor) leaves the location unproven until the
 * page describes the element again and the UI shares it anew. A wrong location is worse than none.
 */
import { readFileSync } from "node:fs";
import {
  hashSource,
  resolveSource,
  sameElementAfter,
  sourceMark,
  splitSelectionToken,
  StaleSourceError,
  type SourceCommit,
  type StaleWhy,
} from "@inspa/core";

/** Most texts one location keeps as proven (each one an Inspa in-place edit of the selected element). */
const MAX_REVS = 64;

/** A location of the shared selection, bound to the texts of its file it is known to hold of. */
export interface HeldLocation {
  /** The location as the routes and readers see it (without a token). */
  readonly location: string;
  /** The file, relative to the project root, when it was found. */
  readonly file?: string;
  /** Why it could not be bound when it was shared: it never held, and never will. */
  readonly why?: StaleWhy;
  readonly abs?: string;
  readonly line?: number;
  readonly column?: number;
  /** `hashSource` of each text of the file the location is proven to name the selected element in. */
  readonly revs: Set<string>;
}

/** Bind `value` (a location, or the page's token for one) to its file as it is now. Never throws. */
export function holdLocation(root: string, value: string, pageRevs: Readonly<Record<string, string>> = {}): HeldLocation {
  const given = splitSelectionToken(value);
  const location = given ? given.location : value;
  try {
    const at = resolveSource(root, value);
    const text = at.code;
    const rev = hashSource(text);
    // The page says its stamps of this file are true of another text: it is behind (or ahead of) the file.
    const shown = Object.prototype.hasOwnProperty.call(pageRevs, at.file) ? pageRevs[at.file] : undefined;
    if (shown !== undefined && shown !== rev) return { location, file: at.file, why: "rev", revs: new Set() };
    const held = { location, file: at.file, abs: at.abs, line: at.line, revs: new Set([rev]) };
    if (at.column === undefined) return held;
    if (!sourceMark(text, at.line, at.column)) return { location, file: at.file, why: "mark", revs: new Set() };
    return { ...held, column: at.column };
  } catch (error) {
    return { location, why: error instanceof StaleSourceError ? error.why : "outside", revs: new Set() };
  }
}

/** After Inspa wrote `commit`: a location it kept in place holds of the new text too. */
export function carryOver(held: HeldLocation, commit: SourceCommit): void {
  if (held.why || held.abs !== commit.abs || !commit.elementsKept || held.line === undefined || held.column === undefined) return;
  if (!held.revs.has(hashSource(commit.before)) || !sameElementAfter(commit.before, commit.after, held.line, held.column)) return;
  held.revs.add(hashSource(commit.after));
  if (held.revs.size > MAX_REVS) held.revs.delete(held.revs.values().next().value!);
}

/** One read of each file for one answer: `abs` → its text and `hashSource` of it, or null when it cannot be read. */
export type FileReads = Map<string, { text: string; rev: string } | null>;

/**
 * Whether `held` still names the selected element in its file as it is now: its token for that
 * text (null for a location without a column, which is proven by the text alone), or why not.
 * The reader resolves that token with `resolveSource` when it reads the source (`buildContext`), so
 * a file that changes between this answer and that read is refused there. `reads` shares one read
 * and one hash of each file between the locations of one answer.
 */
export function proveHeld(held: HeldLocation, reads: FileReads = new Map()): { token: string | null } | { why: StaleWhy } {
  if (held.why || !held.abs || held.line === undefined) return { why: held.why ?? "outside" };
  if (!reads.has(held.abs)) {
    try {
      const text = readFileSync(held.abs, "utf8");
      reads.set(held.abs, { text, rev: hashSource(text) });
    } catch {
      reads.set(held.abs, null);
    }
  }
  const file = reads.get(held.abs);
  if (!file) return { why: "changed" };
  if (!held.revs.has(file.rev)) return { why: "rev" };
  if (held.column === undefined) return { token: null };
  const mark = sourceMark(file.text, held.line, held.column);
  return mark ? { token: `${held.location}#${file.rev}.${mark.text}` } : { why: "mark" };
}
