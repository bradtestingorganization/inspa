/**
 * Recording a flow in Interact mode (master doc › E05 Flow, FR-14: "Make one: select frames in order and New flow, or
 * record one in Interact mode"). Pure: which screen a URL the app went to is, and the steps a navigation adds.
 *
 * The app's frames tell the editor where they went (`inspa:route` for a client-side navigation, `inspa:ready` after a
 * full load, both with the app's `location.href`). The screen is the frame whose route fits that path best (static
 * segments beat parameters, as routes.ts's routeFor); drafts and states are never steps.
 */
import { recordStep } from "./flows.js";
import { routeFor } from "./routes.js";

export interface RecordFrame {
  id: string;
  route: string;
  draft?: boolean;
  stateOf?: string;
}

/** The pathname of `url` (absolute, or a path), or null when it isn't one. */
export function pathOf(url: string): string | null {
  try {
    return new URL(url, "http://inspa.invalid").pathname;
  } catch {
    return null;
  }
}

/** The screen `url` is: the frame whose route fits its path best, or null when none does. */
export function frameForUrl(frames: readonly RecordFrame[], url: string): string | null {
  const path = pathOf(url);
  if (path === null) return null;
  const screens = frames.filter((f) => !f.draft && !f.stateOf && f.route);
  const refs = screens.map((f) => ({ id: f.id, path: f.route, dynamic: /[:*]/.test(f.route) }));
  return routeFor(refs, path)?.id ?? null;
}

/**
 * The steps after frame `from` went to `url`: the frame it went from first (where the walk started, when nothing is
 * recorded yet), then the screen it arrived at. A screen no frame shows adds nothing; a repeat of the last step is kept once.
 *
 * `load` says the frame (re)loaded (`inspa:ready`) rather than navigated (`inspa:route`): a frame that loads at its own
 * screen (it came back into view, the live-frame budget reloaded it, a hot reload) walked nowhere and adds nothing.
 * Known gap: a full-page link back to a frame's own route reads the same and is not recorded.
 */
export function recordNavigation(steps: readonly string[], frames: readonly RecordFrame[], from: string, url: string, load = false): string[] {
  const to = frameForUrl(frames, url);
  if (!to || (load && to === from)) return [...steps];
  const start = steps.length || to === from || !frames.some((f) => f.id === from && !f.draft && !f.stateOf) ? [...steps] : [from];
  return recordStep(start, to);
}

/** A free id for a flow named `name`: its slug, numbered when taken. */
export function recordedFlowId(name: string, taken: readonly { id: string }[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "flow";
  const ids = new Set(taken.map((f) => f.id));
  let id = base;
  for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
  return id;
}
