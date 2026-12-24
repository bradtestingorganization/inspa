/**
 * Pinned states (#234; master doc › E04 Frames › FR-10), the editor's side of the two overlay messages that capture and
 * restore a state (an open modal, a drawer, a wizard step) in a live frame:
 *
 *   capture  UI → app  `inspa:capture-state`  { id }
 *            app → UI  `inspa:state-captured` { id, ok, recipe?, title?, url?, reason? }
 *   restore  UI → app  `inspa:restore-state`  { id, recipe }
 *            app → UI  `inspa:state-restored` { id, ok, reason?, step? }
 *
 * The shapes are `@inspa/protocol`'s (overlay/state-recipe.ts, #440), which replaced this file's stub. They are imported
 * type-only, so the UI bundle carries no zod; {@link isStateRecipe} checks a recipe by hand against the same rules as
 * `StateRecipeSchema` (the daemon drops a pin whose recipe fails them), and a test keeps the two in step. The editor
 * only stores a recipe with the canvas and hands it back; the overlay replays it. `title` is the open dialog's title,
 * for the name the editor offers; `url` is the page the app is on.
 */
import type { CaptureStateMessage, RecipeStep, RecipeTarget, RestoreFailure, StateCapturedMessage, StateRecipe } from "@inspa/protocol";
import { PROTOCOL_VERSION } from "./protocol.js";

export type { RestoreFailure, StateRecipe };

export const CAPTURE_STATE = "inspa:capture-state" satisfies CaptureStateMessage["type"];
export const STATE_CAPTURED = "inspa:state-captured" satisfies StateCapturedMessage["type"];

/** `MAX_RECIPE_BYTES` in `@inspa/protocol`: the largest recipe kept, in UTF-8 bytes of its JSON (a canvas file stays small). */
export const MAX_RECIPE_BYTES = 16 * 1024;
/** `MAX_PIN_STEPS` in `@inspa/protocol` (frame-state-id.ts): the most steps a recipe replays. */
export const MAX_RECIPE_STEPS = 8;
/** `FrameStateIdSchema` in `@inspa/protocol`: the fixture or frame state a recipe runs over. */
const STATE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, min: number, max: number): v is string => typeof v === "string" && v.length >= min && v.length <= max;
const optBool = (v: unknown) => v === undefined || typeof v === "boolean";

function isTarget(v: unknown): v is RecipeTarget {
  return isObj(v) && str(v.selector, 1, 512) && (v.src === null || str(v.src, 1, 512)) && (v.text === undefined || str(v.text, 0, 120));
}

function isStep(v: unknown): v is RecipeStep {
  if (!isObj(v)) return false;
  if (v.action === "click") return isTarget(v.target);
  if (v.action !== "key" || !str(v.key, 1, 32) || !(v.target === null || isTarget(v.target))) return false;
  const m = v.mods;
  return m === undefined || (isObj(m) && optBool(m.alt) && optBool(m.ctrl) && optBool(m.meta) && optBool(m.shift));
}

/**
 * Is this a recipe the overlay can replay (`StateRecipeSchema`): a route starting with `/`, the state it ran over (or
 * null for live data), at most `MAX_RECIPE_STEPS` clicks and keys, and at most `MAX_RECIPE_BYTES` written out.
 */
export function isStateRecipe(v: unknown): v is StateRecipe {
  if (!isObj(v) || !str(v.route, 1, 2048) || !v.route.startsWith("/")) return false;
  if (!(v.state === null || (typeof v.state === "string" && STATE_ID.test(v.state)))) return false;
  if (!Array.isArray(v.steps) || v.steps.length > MAX_RECIPE_STEPS || !v.steps.every(isStep)) return false;
  try {
    return new TextEncoder().encode(JSON.stringify(v)).length <= MAX_RECIPE_BYTES;
  } catch {
    return false;
  }
}

export type CaptureResult = { ok: true; recipe: StateRecipe; title: string | null; url: string | null } | { ok: false; reason: string };

/** How long the app gets to answer a capture, and a restore (a replay can take a moment). */
export const CAPTURE_WAIT_MS = 2000;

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
  if (!isStateRecipe(r.recipe)) return { ok: false, reason: "The app's recording of this state can't be kept: it is too long, or not one inspa can replay." };
  return {
    ok: true,
    recipe: r.recipe,
    title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : null,
    url: typeof r.url === "string" ? r.url : null,
  };
}
