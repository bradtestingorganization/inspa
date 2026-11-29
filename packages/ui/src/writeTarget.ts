/**
 * Where a direct edit on the selection goes, and whether it is already edited (#149; master doc › Canvas screens ›
 * C04 Inspect: the top bar's "Edited" badge and the Design panel's "Writes to StatusPill.tsx as Tailwind classes.
 * No agent, one undo.").
 *
 * Pure, no React and no DOM:
 *
 * - `selectionEdited(session, sel)`: a live step of this session (1..cur: step 0 is the start, steps after `cur`
 *   are undone) targeted the selected element (its `src`, its call site `usage`, or one of a multi-select step's
 *   `also`, compared by file and line), or, for a component's root, changed the component's file (`files`). Undo
 *   back past those steps makes it false again.
 * - `writeTarget(...)`: the file and the styling a direct edit writes, as the Inspector and `writeDirect` already
 *   decide: Tailwind classes in the element's own file in a Tailwind project, else its own stylesheet rule (`GET
 *   /api/breakpoints`' rule): CSS Modules for a `*.module.css`, plain CSS otherwise; with no rule found, the
 *   element's own file, styled as the project is. Null when that isn't known.
 * - `writeFooterText(target, ...)`: the footer's words; Simple (no `filePaths`) names the element instead of the
 *   file ("Writes to Status pill's code.").
 */
import type { SessionInfo } from "./api/session.js";

/** How direct edits are written for an element, in the footer's words. */
export type WriteStyling = "Tailwind classes" | "CSS Modules" | "plain CSS";

export interface WriteTarget {
  /** Root-relative file the write lands in (`src/components/StatusPill.css`). */
  file: string;
  styling: WriteStyling;
  /**
   * The element has no direct-write path (#1493: a shared class, inline styles, ...): its edits go to the agent.
   * The direct write's own sentence, for the tooltip.
   */
  agentOnly?: string;
}

/** `{ file, line }` of `src/App.tsx:12:5` (a selection token `#rev.mark` after it is ignored); null if it isn't one. */
function locOf(src: string | undefined): { file: string; line: number } | null {
  if (!src) return null;
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(src.trim().replace(/#[^#]*$/, ""));
  return m && m[1] && m[2] ? { file: m[1], line: Number(m[2]) } : null;
}

/** The file of a `file:line:col` location (the whole string when it has no line). */
export function srcFile(src: string): string {
  return locOf(src)?.file ?? src.replace(/#[^#]*$/, "");
}

const sameLoc = (a: string | undefined, b: string | undefined): boolean => {
  const x = locOf(a);
  const y = locOf(b);
  return !!x && !!y && x.file === y.file && x.line === y.line;
};

/**
 * Whether the selected element has a step in this session that is not undone. `sel.usage` set means the element is
 * the root of a component instance: a step that wrote the component's own file (its `src`'s file) counts too.
 */
export function selectionEdited(
  session: Pick<SessionInfo, "cur" | "steps"> | null | undefined,
  sel: { src: string; usage?: string | undefined } | null | undefined,
): boolean {
  if (!session || !sel) return false;
  const here = [sel.src, sel.usage].filter((s): s is string => !!s);
  const componentFile = sel.usage ? locOf(sel.src)?.file : undefined;
  return session.steps.some((step) => {
    if (step.n < 1 || step.n > session.cur) return false;
    const srcs = [step.src, ...(step.also ?? []).map((a) => a.src)];
    if (srcs.some((s) => here.some((h) => sameLoc(s, h)))) return true;
    if (!componentFile) return false;
    return srcs.some((s) => locOf(s)?.file === componentFile) || (step.files ?? []).includes(componentFile);
  });
}

/** The styling words for a stylesheet: `CSS Modules` for a `*.module.css`, else `plain CSS`. */
export function stylesheetStyling(file: string): WriteStyling {
  return /\.module\.css$/i.test(file) ? "CSS Modules" : "plain CSS";
}

/** The footer's words for the project's styling as `GET /api/config` says it (`Tailwind v4`, `CSS Modules`, `Plain CSS`). */
export function projectStylingWords(styling: string | null | undefined): WriteStyling | null {
  if (!styling) return null;
  if (/tailwind/i.test(styling)) return "Tailwind classes";
  if (/css modules/i.test(styling)) return "CSS Modules";
  if (/plain css/i.test(styling)) return "plain CSS";
  return null;
}

/**
 * Where a direct edit on the selected element writes, or null when that isn't known. `tailwind`: the project is
 * styled with Tailwind (`GET /api/tailwind`), so the classes are written in the element's own file. `rule`: the
 * element's own stylesheet rule (`GET /api/breakpoints`). With neither, the edit is made at the element's own
 * source, styled as the project is (`projectStyling`, from `GET /api/config`), except in the component view, where
 * the footer is left out (the master doc's rule: hidden there when the write target isn't known).
 */
export function writeTarget(o: {
  src: string | null | undefined;
  tailwind: boolean;
  rule: { file: string } | null | undefined;
  agentOnly?: { why: string } | null | undefined;
  projectStyling?: string | null | undefined;
  componentView?: boolean | undefined;
}): WriteTarget | null {
  if (!o.src) return null;
  const agent = o.agentOnly ? { agentOnly: o.agentOnly.why } : {};
  if (o.tailwind) return { file: srcFile(o.src), styling: "Tailwind classes", ...agent };
  if (o.rule?.file) return { file: o.rule.file, styling: stylesheetStyling(o.rule.file), ...agent };
  const styling = projectStylingWords(o.projectStyling);
  if (o.componentView || !styling) return null;
  return { file: srcFile(o.src), styling, ...agent };
}

/** `StatusPill.tsx` from `src/components/StatusPill.tsx`. */
export function baseName(file: string): string {
  return file.split("/").pop() || file;
}

/** "Status pill's code" (Simple): the element named plainly, as the chip names it. */
export function plainCode(name: string): string {
  return `${name}’s code`;
}

/**
 * The footer's three parts: where (`where`, the file's name in Pro, the element's code in Simple), how ("as Tailwind
 * classes", Pro only: Simple hides how code is written along with file paths) and the promise ("No agent, one undo.",
 * or "Your agent makes it, one undo." for an element with no direct-write path).
 */
export function writeFooterText(t: WriteTarget, o: { filePaths: boolean; name: string }): { where: string; how: string; tail: string } {
  return {
    where: o.filePaths ? baseName(t.file) : plainCode(o.name),
    how: o.filePaths ? ` as ${t.styling}` : "",
    tail: t.agentOnly ? "Your agent makes it, one undo." : "No agent, one undo.",
  };
}
