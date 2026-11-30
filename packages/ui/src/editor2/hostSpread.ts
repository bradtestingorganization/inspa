/**
 * Spread is your view only (E04 FR-7: "Spread is your view only; teammates still see one frame").
 *
 * Which screens this person has spread, and into which states, lives in this browser, never in the layout file: the
 * frames are composed from the layout plus this record (`withSpread`, run by `docOf` and `factsOf`), so the layout on
 * disk never changes when someone spreads or collapses. Spreading makes room in the view only (`setScreenStates` moves
 * the screens the row would cover); Collapse drops the record, so those screens are back where the file has them.
 *
 * A screen's entry is its spread states; an empty list means "folded in my view" (it also hides a row of states an
 * older layout saved). No entry means the layout decides.
 */
import { setScreenStates, type WorkspaceDoc } from "../canvasModel.js";

const KEY = "inspa.editor.spread";

export type SpreadRecord = Record<string, string[]>;

/** This person's spread, by screen id. Empty when storage is blocked or holds something else. */
export function readSpread(): SpreadRecord {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: SpreadRecord = {};
    for (const [id, list] of Object.entries(v)) if (Array.isArray(list)) out[id] = list.filter((s): s is string => typeof s === "string");
    return out;
  } catch {
    return {};
  }
}

/** Spread `screen` into `states` in this person's view, or fold it back (`[]`). */
export function setSpread(screen: string, states: readonly string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readSpread(), [screen]: [...states] }));
  } catch {
    /* kept for nobody: the view stays as the layout says */
  }
}

/** The layout as this person sees it: each spread screen with its row of states, made room for; each folded one without. */
export function withSpread(ws: WorkspaceDoc, spread: SpreadRecord = readSpread()): WorkspaceDoc {
  let out = ws;
  for (const [id, states] of Object.entries(spread)) out = setScreenStates(out, id, states);
  return out;
}
