/**
 * Blast radius (#233; master doc › Designer panel P0-8, C04 select and edit): before an edit of shared code lands, which
 * canvas screens it changes. Each screen's live frame reports every `data-inspa-src` on its page (`inspa:page-srcs`,
 * kept per screen in stores/screenSrcs.tsx); the screens whose page renders what the edit writes to are the ones it
 * changes.
 *
 * What an edit writes to (`blastTarget`): with Applies to: Component, the component's file (every line of it, as the
 * definition is shared by every use); otherwise the one source line it edits (an instance's call site, or a plain
 * element), which is all that changes there. What an agent's plan writes to (`planTargets`, Plan first #736): every
 * file it names, whole, as the run may change any line of them.
 *
 * Used on (#233 part 3; master doc › E09 Inspector IN-11, C04): the inspector names every screen the selection's
 * component is on (`usedOnTarget`, `usedOn`), at every Applies to, and outlines the ones this edit changes. Before a
 * Component edit lands, that is the blast radius.
 */
import type { EditSelection, MultiEditSelection } from "./protocol.js";

/** What an edit writes to: a whole file, or one line of it. */
export interface BlastTarget {
  file: string;
  /** Only this line of `file`; omitted = any line (a component's definition). */
  line?: number;
}

/** `{ file, line }` of a `file:line[:col]` source; null when it isn't one. */
export function parseSrcLocation(src: string): { file: string; line: number } | null {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(src.trim());
  if (!m || !m[1] || !m[2]) return null;
  return { file: m[1], line: Number(m[2]) };
}

/**
 * What the Design panel's edit of `target` writes to: the component's file at Component scope, else the edited line.
 * A multi-selection (several sites at once) has no single blast radius: null.
 */
export function blastTarget(target: EditSelection | MultiEditSelection | null | undefined): BlastTarget | null {
  if (!target) return null;
  if ("also" in target && target.also?.length) return null;
  const loc = parseSrcLocation(target.src);
  if (!loc) return null;
  return target.scope === "component" && target.usage ? { file: loc.file } : loc;
}

/**
 * The file the selection's component is written in, for Used on: its definition's file at either Applies to (an
 * instance's `definition`, else `src`); a plain element's own file. Null for a multi-selection or a malformed src.
 */
export function usedOnTarget(target: EditSelection | MultiEditSelection | null | undefined): BlastTarget | null {
  if (!target) return null;
  if ("also" in target && target.also?.length) return null;
  const loc = parseSrcLocation(target.definition ?? target.src);
  return loc ? { file: loc.file } : null;
}

/** Used on: the screens the selection's component is on, and which of them this edit changes. */
export interface UsedOn<S> {
  /** Every screen that renders the component, the ones this edit changes first, each part in the canvas's order. */
  screens: S[];
  /** The ids of the screens this edit changes (outlined). */
  changes: string[];
}

/**
 * Used on (IN-11): the screens whose last reported page renders `used` (the component's file), and which of them render
 * `edit` (what the edit writes to). `current`, the screen being edited, always counts as both: the selection is on it,
 * and its own frame may not have reported (the focused screen's notes are the editor's). Empty when the component is on
 * one screen or none, or nothing is selected: there is nothing to warn about.
 *
 * Page reports carry each element's `data-inspa-src`, not its call site (`data-inspa-usage`), so an instance edit whose
 * call site sits in shared code (a layout) counts only the screens that render that line as a src.
 */
export function usedOn<S extends { id: string }>(
  screens: readonly S[],
  srcsByScreen: Readonly<Record<string, readonly string[] | undefined>>,
  used: BlastTarget | null,
  edit: BlastTarget | null,
  current: string | null,
): UsedOn<S> {
  if (!used) return { screens: [], changes: [] };
  const renders = (s: S, t: BlastTarget) => {
    const srcs = srcsByScreen[s.id];
    return !!srcs && rendersTarget(srcs, t);
  };
  const on = screens.filter((s) => s.id === current || renders(s, used));
  if (on.length < 2) return { screens: [], changes: [] };
  const changes = on.filter((s) => s.id === current || (!!edit && renders(s, edit)));
  return { screens: [...changes, ...on.filter((s) => !changes.includes(s))], changes: changes.map((s) => s.id) };
}

/** Normalise a project path as the overlay stamps it: forward slashes, no leading `./`. */
const normPath = (f: string) => f.trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");

/**
 * What a plan that touches `files` writes to: each file, whole (a `file:line[:col]` loses its line: the run may edit any
 * line of it), once each. Blank entries are dropped.
 */
export function planTargets(files: readonly string[] | null | undefined): BlastTarget[] {
  const out: BlastTarget[] = [];
  for (const raw of files ?? []) {
    const f = normPath(parseSrcLocation(raw)?.file ?? raw);
    if (f && !out.some((t) => t.file === f)) out.push({ file: f });
  }
  return out;
}

/** The page renders `target`: one of its srcs is in the file (and on the line, when the target has one). */
export function rendersTarget(srcs: readonly string[], target: BlastTarget): boolean {
  return srcs.some((src) => {
    const loc = parseSrcLocation(src);
    return !!loc && loc.file === target.file && (target.line === undefined || loc.line === target.line);
  });
}

/**
 * The screens an edit of `target` changes, in the canvas's order: every screen whose last reported page renders it
 * (several targets, as a plan's files: any of them). Empty when it changes none, or only `current` (the screen being
 * edited: the designer is looking at it already), or the target is unknown. A screen that never reported its page
 * (never live) is not counted.
 */
export function affectedScreens<S extends { id: string }>(
  screens: readonly S[],
  srcsByScreen: Readonly<Record<string, readonly string[] | undefined>>,
  target: BlastTarget | readonly BlastTarget[] | null,
  current: string | null,
): S[] {
  const targets: readonly BlastTarget[] = !target ? [] : "file" in target ? [target] : target;
  if (targets.length === 0) return [];
  const hit = screens.filter((s) => {
    const srcs = srcsByScreen[s.id];
    return !!srcs && targets.some((t) => rendersTarget(srcs, t));
  });
  if (hit.length === 0 || (hit.length === 1 && hit[0]!.id === current)) return [];
  return hit;
}

/** `Changes 3 screens`: the strip's heading. */
export function blastLabel(n: number): string {
  return `Changes ${n} screen${n === 1 ? "" : "s"}`;
}
