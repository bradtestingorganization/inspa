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

/**
 * How old a shots list may be before a step it shows as still being shot is asked about again. History asks again
 * every 1.5 s while the after picture is being taken, so each of its polls reads a new list, and every card polling
 * in the same moment shares it.
 */
export const PENDING_STALE_MS = 1000;

/**
 * How long one list serves every card that asks (#1477): opening History mounts its cards over a few frames, so they
 * all read the open's one list. A later open asks again, which also picks up shots that landed after a list was read
 * without them (an edit doesn't wait for its screenshots).
 */
export const SHOTS_FRESH_MS = 5000;

/**
 * One shots list for the whole of History (#1477): before, each mounted change fetched and parsed all of
 * `GET /api/session/shots?wait=0` for its own step, so opening a 170-turn History made 170 requests and parsed the
 * whole list each time (quadratic, and long main-thread tasks, E14 SY-6, T-MO-08). Now the list is fetched once and
 * every card reads its step from it. It is fetched again only when there can be new shots:
 *   - `key` changed: the session has a new step (or moved), so the host passes something that changes with the steps;
 *   - the asked step is still being shot (`pending`) and the list is older than {@link PENDING_STALE_MS};
 *   - the list is older than {@link SHOTS_FRESH_MS} (History opened again later).
 * Calls in the same moment share one request. A failed request is not kept, so the next call asks again.
 */
export function shotsCache(
  fetchShots: () => Promise<Pick<SessionShots, "steps" | "fix">>,
  now: () => number = Date.now,
): (key: string, n: number) => Promise<StepShotsView> {
  type Held = { key: string; at: number; list: Promise<Pick<SessionShots, "steps" | "fix">> };
  let held: Held | null = null;
  const ask = (key: string): Held => {
    const entry: Held = { key, at: now(), list: fetchShots() };
    held = entry;
    entry.list.catch(() => {
      if (held === entry) held = null;
    });
    return entry;
  };
  return async (key, n) => {
    const entry = held && held.key === key && now() - held.at < SHOTS_FRESH_MS ? held : ask(key);
    let list = await entry.list;
    if (list.steps.find((s) => s.n === n)?.pending) {
      // Another card may already have asked again while this one waited: read that list instead of a third.
      const newer = held && held !== entry && held.key === key ? held : null;
      if (newer) list = await newer.list;
      else if (now() - entry.at >= PENDING_STALE_MS) list = await ask(key).list;
    }
    return stepShotsView(list, n);
  };
}
