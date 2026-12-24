/**
 * Ask first (#142, master doc › Agentic features › Staying in control): runs over N files, new dependencies or
 * locked elements stop for approval before they land; with Visual only on (#239, master doc › PANEL-Actions › P0-3:
 * "logic changes need approval"), so does a step that changes behaviour. This file is the decision only, and pure:
 * the edit runner (`edit/run.ts`) gathers a step's change set, asks {@link askFirst}, and holds the step on its own
 * ref when the answer is yes (`edit/held-runs.ts`).
 */
import ts = require("typescript");
import type { AskFirstRules } from "../controls.js";
import type { SharedPart } from "./shared-parts.js";
import { findJsxElement } from "../edit/text.js";

/** Why a run stopped: too many files, a new dependency, a locked element it changed, a change to behaviour, or a part other places use. */
export type AskFirstReason = "files" | "dependency" | "locked" | "behaviour" | "shared";

/** What one step changed, as far as the rules care. */
export interface StepChangeSet {
  /** Root-relative files the step changed. */
  files: readonly string[];
  /** Packages the step added to a `package.json`'s dependencies (see {@link addedDependencies}). */
  dependencies?: readonly string[];
  /** Locked elements (`file:line`) the step changed (see {@link touchedLocks}). */
  locked?: readonly string[];
  /** Why the step changes behaviour, when it does (`BehaviourChange.reasons`, `guardrails/visual-only.ts`). */
  behaviour?: readonly string[];
  /** Parts used elsewhere too that the step changes, when nobody said "everywhere" (`partsToAsk`). */
  shared?: readonly SharedPart[];
}

export interface AskFirstVerdict {
  needsApproval: boolean;
  /** In a fixed order: files, dependency, locked, behaviour, shared. Empty when the step may land. */
  reasons: AskFirstReason[];
}

/** What else decides a hold, besides the ask-first rules: the designer's Visual only switch (`visualOnly`). */
export interface AskFirstOptions {
  /** Visual only is on: a step that changes behaviour asks first. */
  visualOnly?: boolean;
}

/** Whether a step needs approval before it lands, and why. */
export function askFirst(rules: AskFirstRules, change: StepChangeSet, opts: AskFirstOptions = {}): AskFirstVerdict {
  const reasons: AskFirstReason[] = [];
  if (change.files.length > rules.maxFiles) reasons.push("files");
  if (rules.newDependencies && (change.dependencies?.length ?? 0) > 0) reasons.push("dependency");
  if (rules.lockedElements && (change.locked?.length ?? 0) > 0) reasons.push("locked");
  if (opts.visualOnly && (change.behaviour?.length ?? 0) > 0) reasons.push("behaviour");
  if (change.shared?.length) reasons.push("shared");
  return { needsApproval: reasons.length > 0, reasons };
}

/** At most this many behaviour reasons are named in a held step's note; the step keeps them all. */
const NOTE_BEHAVIOUR_REASONS = 3;

/** The dependency fields of `package.json` a new entry in counts as a new dependency. */
export const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

function dependencyNames(text: string | null | undefined): Set<string> | null {
  if (text === null || text === undefined) return new Set();
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    return null;
  }
  const names = new Set<string>();
  if (!pkg || typeof pkg !== "object") return names;
  for (const field of DEPENDENCY_FIELDS) {
    const deps = (pkg as Record<string, unknown>)[field];
    if (deps && typeof deps === "object" && !Array.isArray(deps)) for (const name of Object.keys(deps)) names.add(name);
  }
  return names;
}

/**
 * Packages in `after` that `before` did not list in any dependency field (a `package.json`'s text; null = no file),
 * sorted. A version change of a package already there is not a new dependency. An `after` that is not JSON is
 * reported as `["(package.json is not valid JSON)"]`, so it is never waved through.
 */
export function addedDependencies(before: string | null | undefined, after: string | null | undefined): string[] {
  const now = dependencyNames(after);
  if (now === null) return ["(package.json is not valid JSON)"];
  const was = dependencyNames(before) ?? new Set<string>();
  return [...now].filter((n) => !was.has(n)).sort();
}

/** What a diff's hunks changed on the old side: lines removed or replaced, and where lines were inserted. */
export interface OldSideChanges {
  /** Old-side line numbers (1-based) removed or replaced. */
  removed: number[];
  /** Lines were inserted right before each of these old-side lines (`n + 1` = after the last line). */
  insertedBefore: number[];
}

/** Read the old side of unified diff hunks (from the first `@@` line, as `FileDiff.diff` holds them). */
export function oldSideChanges(hunks: string): OldSideChanges {
  const removed: number[] = [];
  const insertedBefore: number[] = [];
  let old = 0;
  for (const l of hunks.split("\n")) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(l);
    if (h) {
      // `-0,0` (a new file) and `-n,0` (insert after line n) both point after line `n`.
      old = h[2] === "0" ? Number(h[1]) + 1 : Number(h[1]);
      continue;
    }
    if (l.startsWith("-")) removed.push(old++);
    else if (l.startsWith("+")) {
      if (insertedBefore.at(-1) !== old) insertedBefore.push(old);
    } else if (l.startsWith(" ")) old++;
  }
  return { removed, insertedBefore };
}

const JSX_FILE = /\.(?:[jt]sx|[cm]?js)$/i;

/**
 * The lines a locked element spans in `text`: the JSX element that starts on `line` (from its `<` to its closing
 * tag), the whole component when `line` is where one is declared (a page locked from its menu), or just that line when
 * there is neither (a CSS rule, a non-JSX file, a line that moved).
 */
export function lockedSpan(file: string, text: string, line: number): [number, number] {
  if (!JSX_FILE.test(file)) return [line, line];
  try {
    const kind = /\.tsx$/i.test(file) ? ts.ScriptKind.TSX : /\.ts$/i.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
    const el = findJsxElement(sf, line, 1) ?? sf.statements.find((st) => lineOf(st.getStart(sf)) === line && !ts.isImportDeclaration(st));
    if (!el) return [line, line];
    const end = lineOf(el.getEnd());
    return [line, Math.max(line, end)];
  } catch {
    return [line, line];
  }
}

/** One changed file, for {@link touchedLocks}. */
export interface ChangedFile {
  /** The file before the step; null when the step created it. */
  before: string | null;
  /** The step's diff hunks for it; null when there is no usable diff (deleted, binary, too big): every lock in it counts. */
  hunks: string | null;
}

/**
 * The locks (`file:line`) a step changed: a line of the locked element removed or replaced, or lines inserted inside
 * it. Only files in `changed` are looked at; the order of `locks` is kept.
 */
export function touchedLocks(locks: readonly string[], changed: ReadonlyMap<string, ChangedFile>): string[] {
  const out: string[] = [];
  for (const lock of locks) {
    const m = /^(.+):(\d+)$/.exec(lock);
    if (!m) continue;
    const file = m[1]!;
    const line = Number(m[2]);
    const c = changed.get(file);
    if (!c) continue;
    if (c.before === null) continue; // a new file holds nothing that was locked
    if (c.hunks === null) {
      out.push(lock);
      continue;
    }
    const [start, end] = lockedSpan(file, c.before, line);
    const { removed, insertedBefore } = oldSideChanges(c.hunks);
    if (removed.some((n) => n >= start && n <= end) || insertedBefore.some((n) => n > start && n <= end)) out.push(lock);
  }
  return out;
}

/** The sentence a held step's summary ends with. */
export function askFirstNote(verdict: AskFirstVerdict, change: StepChangeSet, rules: AskFirstRules): string {
  const why: string[] = [];
  for (const r of verdict.reasons) {
    if (r === "files") why.push(`it changes ${change.files.length} ${change.files.length === 1 ? "file" : "files"} (more than ${rules.maxFiles})`);
    if (r === "dependency") why.push(`it adds ${change.dependencies!.length === 1 ? "a dependency" : "dependencies"}: ${change.dependencies!.join(", ")}`);
    if (r === "locked") why.push(`it changes ${change.locked!.length === 1 ? "a locked element" : "locked elements"}: ${change.locked!.join(", ")}`);
    if (r === "behaviour") {
      const all = change.behaviour!;
      const named = all.slice(0, NOTE_BEHAVIOUR_REASONS).join("; ");
      const more = all.length > NOTE_BEHAVIOUR_REASONS ? ` (and ${all.length - NOTE_BEHAVIOUR_REASONS} more)` : "";
      why.push(`it changes how the app behaves, and Visual only is on: ${named}${more}`);
    }
    if (r === "shared") {
      const p = change.shared![0]!;
      why.push(
        `it changes ${p.name} everywhere it is used (${p.places} ${p.places === 1 ? "place" : "places"}, ${p.pages.length} ${p.pages.length === 1 ? "page" : "pages"})`,
      );
    }
  }
  return `Held for your approval before it lands: ${why.join("; ")}. Approve to keep it, or reject to drop it.`;
}
