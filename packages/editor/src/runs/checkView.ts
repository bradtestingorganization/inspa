/**
 * What a run's edit tells the check pass about the frame it was made on (RN-11 › Render, #444; engine #1013 and #1024):
 * the frame's size (the step's shots are taken at it), the state it shows, its other states on the canvas, and the
 * other canvas screens the selection's component is on (Used on, IN-11). The check pass renders the step in each of
 * them. Pure and DOM-free: the composer computes it when a prompt is sent (it holds the pages' srcs), the host sends it
 * as `POST /api/edit { view }`.
 *
 * A frame's state comes from its id: a spread state frame is `<screen>~state-<id>`, a pinned one `<screen>~pin-<id>`
 * (state id `pin-<id>`; accepted, not rendered yet). `loading` and `request-error` are request holds, not fixture
 * states (`screenRoute`), so they are left out: the check pass would ask for fixtures that don't exist.
 */
import type { Frame } from "../doc.js";
import { parseSrcLocation, usedOn } from "../usedOn.js";

export interface RunView {
  /** The frame's size in CSS px. */
  width: number;
  height: number;
  /** The state the run's frame shows; none for the app's own data. */
  state?: string;
  /** The frame's other states on the canvas (spread first, then pinned), at most {@link MAX_RUN_VIEW_STATES}. */
  states?: string[];
  /** The routes of the other canvas screens the selection's component is on, at most {@link MAX_RUN_VIEW_USED_ON}. */
  usedOn?: string[];
}

/** The protocol's caps (`EditViewSchema` in @inspa/protocol commands/agent-edit.ts). */
export const MAX_RUN_VIEW_STATES = 4;
export const MAX_RUN_VIEW_USED_ON = 3;
const MIN_SIZE = 100;
const MAX_SIZE = 4000;

/** A frame state id (`FrameStateIdSchema`). */
const STATE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Request holds, not fixture states. */
const NOT_FIXTURES: ReadonlySet<string> = new Set(["loading", "request-error"]);

/** The screen a frame belongs to: its own id, or the screen a state frame sits beside. */
const screenOf = (f: Pick<Frame, "id" | "stateOf">) => f.stateOf ?? f.id;

/** The state id frame `f` shows from its id (`~state-empty` → `empty`, `~pin-new` → `pin-new`); null for a screen's own frame. */
export function frameStateId(f: Pick<Frame, "id" | "stateOf">): string | null {
  if (!f.stateOf) return null;
  const rest = f.id.startsWith(`${f.stateOf}~`) ? f.id.slice(f.stateOf.length + 1) : "";
  const id = rest.startsWith("state-") ? rest.slice("state-".length) : rest.startsWith("pin-") ? rest : "";
  return STATE_ID.test(id) && !NOT_FIXTURES.has(id) ? id : null;
}

/** A same-origin path the protocol accepts (`EditViewRouteSchema`): `/…`, not `//host` or `/\host`, no control characters. */
const isRoute = (r: string) => /^\/(?![/\\])/.test(r) && r.length <= 500 && ![...r].some((c) => c.charCodeAt(0) < 0x20);

/**
 * The view a run made on frame `frameId` sends. `src`: the selected element's `data-inspa-src`, for Used on (a whole
 * screen as the target names none). `srcs`: each live frame's page srcs (`inspa:page-srcs`). Undefined when the frame
 * is unknown or its size is outside what the server takes (it would drop the whole view).
 */
export function runView(
  frames: readonly Frame[],
  frameId: string | null | undefined,
  src?: string | null,
  srcs: Readonly<Record<string, readonly string[] | undefined>> = {},
): RunView | undefined {
  const frame = frameId ? frames.find((f) => f.id === frameId) : undefined;
  if (!frame) return undefined;
  const width = Math.round(frame.w);
  const height = Math.round(frame.h);
  if (![width, height].every((n) => Number.isFinite(n) && n >= MIN_SIZE && n <= MAX_SIZE)) return undefined;
  const screen = screenOf(frame);
  const state = frameStateId(frame) ?? undefined;
  // The frame's other states: the screen's spread states, then its pinned ones; the run's own state once, not again.
  const row = frames.filter((f) => f.stateOf === screen).map(frameStateId);
  const ids = [...row.filter((s) => s && !s.startsWith("pin-")), ...row.filter((s) => s?.startsWith("pin-"))] as string[];
  const states = [...new Set(ids)].filter((s) => s !== state).slice(0, MAX_RUN_VIEW_STATES);
  // Used on (IN-11): the other screens the component is on, by route; the run's own route is rendered anyway.
  const loc = src ? parseSrcLocation(src) : null;
  const on = loc ? usedOn(frames, srcs, { file: loc.file }, { file: loc.file, line: loc.line }, frame.id).screens : [];
  const routes = on.filter((f) => !f.draft && screenOf(f) !== screen && f.route && f.route !== frame.route && isRoute(f.route)).map((f) => f.route);
  const used = [...new Set(routes)].slice(0, MAX_RUN_VIEW_USED_ON);
  return {
    width,
    height,
    ...(state ? { state } : {}),
    ...(states.length ? { states } : {}),
    ...(used.length ? { usedOn: used } : {}),
  };
}
