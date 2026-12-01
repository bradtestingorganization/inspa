/**
 * History › before and after on one change (C11, #880), ported from editor 1's `ChangeShots` (#1369): the daemon's
 * shots for one step, as the editor shows them. The whole screen on each side (the Viewing cover uses those), the
 * element close-up pair when both sides have one, what both sides were shot in, whether the after picture is still
 * being taken, and why there is none (with the fix when there is no screenshot browser to be had).
 */
import type { StepShotsView } from "@inspa/editor";
import type { SessionShots, ShotConditions, ShotSide, StepShots } from "../api.js";

/** The picture of one side: the element close-up when there is one, else the screen. */
export function thumbOf(side: ShotSide | undefined): { src: string; of: "element" | "screen" } | null {
  if (side?.element) return { src: side.element, of: "element" };
  if (side?.page) return { src: side.page, of: "screen" };
  return null;
}

/** `1280 × 800 · dark theme · /invoices?state=empty`: what both sides were shot in. */
export function conditionsText(c: ShotConditions | undefined): string {
  if (!c) return "";
  return [`${c.width} × ${c.height}`, c.theme ? `${c.theme} theme` : "the app's own theme", ...(c.route ? [c.route] : [])].join(" · ");
}

/**
 * A reason that means there is no screenshot browser to be had (so the fix applies). One that is still being looked
 * for or downloaded needs no fix: the next change will have its shots.
 */
export const noBrowser = (reason: string): boolean => /^no screenshot browser/.test(reason);

/** One step's shots for the editor, from `GET /api/session/shots?wait=0`. */
export function stepShotsView(r: Pick<SessionShots, "steps" | "fix">, n: number): StepShotsView {
  const step: StepShots | undefined = r.steps.find((s) => s.n === n);
  const before = step?.before?.page;
  const after = step?.after?.page;
  // The close-up pair only when both sides have one: a slider over an element and a screen would compare nothing.
  const eb = step?.before?.element;
  const ea = step?.after?.element;
  const pending = !!step?.pending && !after && !ea;
  const reason = step?.after?.skipped ?? step?.before?.skipped;
  const why = pending
    ? "Still taking the after picture"
    : reason
      ? `No before and after: ${reason}.${r.fix && noBrowser(reason) ? ` ${r.fix}` : ""}`
      : undefined;
  const c = step?.conditions;
  return {
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    // While the after picture is being taken, the before close-up already shows, so the pair doesn't jump from screen to element.
    ...(eb && ea ? { element: { before: eb, after: ea } } : eb && pending ? { element: { before: eb } } : {}),
    ...(c ? { conditions: { width: c.width, height: c.height, ...(c.theme ? { theme: c.theme } : {}), ...(c.route ? { route: c.route } : {}) } } : {}),
    ...(pending ? { pending: true } : {}),
    ...(why ? { why } : {}),
  };
}
