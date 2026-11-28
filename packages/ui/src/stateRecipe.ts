/**
 * Pinned states (#234), the editor's side of the two overlay messages that capture and restore a state
 * (an open modal, a drawer, a wizard step) in a live frame:
 *
 *   capture  UI → app  `inspa:capture-state`  { id }
 *            app → UI  `inspa:state-captured` { id, ok: true, recipe, title?, url? } | { id, ok: false, reason? }
 *   restore  UI → app  `inspa:restore-state`  { id, recipe }
 *            app → UI  `inspa:state-restored` { id, ok, reason? }
 *
 * The recipe is the overlay's (it may replay the interactions since load): to the editor it is opaque
 * JSON, only stored with the canvas and handed back. `title` is the open dialog's title, for the name the
 * editor offers; `url` is the page the app is on.
 *
 * A typed STUB until the engine lane defines these in `@inspa/protocol` and the overlay answers them:
 * then the types here are swapped for the protocol's. Until then ./MockStateOverlay.ts answers them in tests.
 */
import { PROTOCOL_VERSION } from "./protocol.js";

/** What the overlay needs to put a state back: any JSON value, opaque to the editor. */
export type StateRecipe = unknown;

export const CAPTURE_STATE = "inspa:capture-state";
export const STATE_CAPTURED = "inspa:state-captured";
export const RESTORE_STATE = "inspa:restore-state";
export const STATE_RESTORED = "inspa:state-restored";

export interface CaptureStateMessage {
  type: typeof CAPTURE_STATE;
  version: typeof PROTOCOL_VERSION;
  id: string;
}
export type StateCapturedMessage = { type: typeof STATE_CAPTURED; version: typeof PROTOCOL_VERSION; id: string } & (
  | { ok: true; recipe: StateRecipe; title?: string; url?: string }
  | { ok: false; reason?: string }
);
export interface RestoreStateMessage {
  type: typeof RESTORE_STATE;
  version: typeof PROTOCOL_VERSION;
  id: string;
  recipe: StateRecipe;
}
export interface StateRestoredMessage {
  type: typeof STATE_RESTORED;
  version: typeof PROTOCOL_VERSION;
  id: string;
  ok: boolean;
  reason?: string;
}

/** The largest recipe kept, as JSON: a canvas file stays small. */
export const MAX_RECIPE_CHARS = 16_000;

/** Can this be stored as a recipe: JSON (not undefined or a function), at most `MAX_RECIPE_CHARS` written out. */
export function isStateRecipe(v: unknown): v is StateRecipe {
  if (v === undefined) return false;
  try {
    const json = JSON.stringify(v);
    return typeof json === "string" && json.length <= MAX_RECIPE_CHARS;
  } catch {
    return false;
  }
}

export type CaptureResult = { ok: true; recipe: StateRecipe; title: string | null; url: string | null } | { ok: false; reason: string };
export type RestoreResult = { ok: true } | { ok: false; reason: string };

/** How long the app gets to answer a capture, and a restore (a replay can take a moment). */
export const CAPTURE_WAIT_MS = 2000;
export const RESTORE_WAIT_MS = 8000;

const NO_ANSWER = "The app didn't answer: its inspa overlay can't capture or restore states yet.";

let seq = 0;
const newId = (kind: string) => `${kind}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/** Post `msg` to `win` and wait for its `reply` with the same id from that window; null after `ms`. */
function ask<T extends { id?: unknown }>(win: Window, msg: { id: string }, reply: string, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const done = (v: T | null) => {
      window.removeEventListener("message", on);
      clearTimeout(timer);
      resolve(v);
    };
    const on = (e: MessageEvent) => {
      const m = e.data as { type?: unknown; version?: unknown; id?: unknown } | null;
      if (e.source !== win || !m || typeof m !== "object" || m.type !== reply || m.version !== PROTOCOL_VERSION || m.id !== msg.id) return;
      done(m as T);
    };
    const timer = setTimeout(() => done(null), ms);
    window.addEventListener("message", on);
    try {
      win.postMessage(msg, "*");
    } catch {
      done(null);
    }
  });
}

/** Ask the app in `win` for a recipe of the state it is in now. */
export async function captureState(win: Window, ms = CAPTURE_WAIT_MS): Promise<CaptureResult> {
  const msg: CaptureStateMessage = { type: CAPTURE_STATE, version: PROTOCOL_VERSION, id: newId("capture") };
  const r = await ask<StateCapturedMessage>(win, msg, STATE_CAPTURED, ms);
  if (!r) return { ok: false, reason: NO_ANSWER };
  if (r.ok !== true) return { ok: false, reason: typeof r.reason === "string" && r.reason ? r.reason : "The app couldn't capture this state." };
  if (!isStateRecipe(r.recipe)) return { ok: false, reason: "The app's recipe for this state is too big to keep." };
  return { ok: true, recipe: r.recipe, title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : null, url: typeof r.url === "string" ? r.url : null };
}

/** Ask the app in `win` to put itself back in the state `recipe` describes. */
export async function restoreState(win: Window, recipe: StateRecipe, ms = RESTORE_WAIT_MS): Promise<RestoreResult> {
  const msg: RestoreStateMessage = { type: RESTORE_STATE, version: PROTOCOL_VERSION, id: newId("restore"), recipe };
  const r = await ask<StateRestoredMessage>(win, msg, STATE_RESTORED, ms);
  if (!r) return { ok: false, reason: NO_ANSWER };
  return r.ok === true ? { ok: true } : { ok: false, reason: typeof r.reason === "string" && r.reason ? r.reason : "The app couldn't open this state." };
}

/** The route (path, query, hash) of a page URL the overlay reported, or null. */
export function routeOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url, "http://x");
    return u.pathname + u.search + u.hash;
  } catch {
    return null;
  }
}
