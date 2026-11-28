/**
 * Appearance (#216): the canvas tone, the ground behind the app frames. Warm is the master doc's --canvas; neutral is
 * a grey of the same lightness (tokens.css, `<html data-canvas="neutral">`), for designers judging colour. Only the
 * ground changes: paper, panels and the user's frames stay as they are. The choice is per viewer, in localStorage;
 * when storage is missing or blocked it lasts until the page reloads. Call `applyStoredAppearance()` at boot, before
 * first paint, so the canvas never flashes warm.
 */
export type CanvasTone = "warm" | "neutral";
export const CANVAS_TONES: readonly CanvasTone[] = ["warm", "neutral"];

const KEY = "inspa:canvas-tone";
const ATTR = "data-canvas";

/** The tone chosen on this page, which wins over storage (storage may have refused it). */
let chosen: CanvasTone | undefined;

function readStored(): CanvasTone {
  try {
    return globalThis.localStorage?.getItem(KEY) === "neutral" ? "neutral" : "warm";
  } catch {
    return "warm";
  }
}

function show(tone: CanvasTone, doc: Document | undefined): void {
  const el = doc?.documentElement;
  if (!el) return;
  if (tone === "neutral") el.setAttribute(ATTR, "neutral");
  else el.removeAttribute(ATTR);
}

/** The viewer's canvas tone: warm unless they picked neutral. */
export function getCanvasTone(): CanvasTone {
  return chosen ?? readStored();
}

/** Show `tone` behind the frames now and remember it for this viewer. */
export function setCanvasTone(tone: CanvasTone, doc: Document | undefined = globalThis.document): void {
  chosen = tone === "neutral" ? "neutral" : "warm";
  show(chosen, doc);
  try {
    if (chosen === "neutral") globalThis.localStorage?.setItem(KEY, chosen);
    else globalThis.localStorage?.removeItem(KEY);
  } catch {
    /* storage blocked: the tone holds for this page */
  }
}

/** Put the stored appearance on `<html>`; boot calls this before first paint. Returns the tone it applied. */
export function applyStoredAppearance(doc: Document | undefined = globalThis.document): CanvasTone {
  const tone = getCanvasTone();
  show(tone, doc);
  return tone;
}
