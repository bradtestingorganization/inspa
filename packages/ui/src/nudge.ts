/**
 * Keyboard nudge (#305): arrow keys step the selection's margin, Shift+arrows its
 * width/height, through the project's spacing/size tokens (never raw pixels).
 *
 * Mapping (element moves the way the arrow points):
 *   ArrowUp    → top margin one spacing token smaller
 *   ArrowDown  → top margin one spacing token larger
 *   ArrowLeft  → left margin one spacing token smaller
 *   ArrowRight → left margin one spacing token larger
 *   Shift+ArrowUp / Shift+ArrowDown    → height one size token smaller / larger
 *   Shift+ArrowLeft / Shift+ArrowRight → width one size token smaller / larger
 * Alt+arrows stay "walk to parent/child" (#129) and ⌘/Ctrl+arrows are left alone.
 *
 * A margin nudge rewrites the `margin` shorthand (like the box-model diagram, #311),
 * so it stays one pending change per property however often it is pressed.
 *
 * Pure: no React, no DOM.
 */
import { boxChange, stepSide, type Side } from "./boxSpacing.js";
import { stepToken, tokenChange, tokensFor } from "./inspectorModel.js";
import type { StyleChange } from "./protocol.js";
import type { Token } from "./tokens.js";

export type NudgeTarget = { prop: "margin"; side: Side; dir: 1 | -1 } | { prop: "width" | "height"; dir: 1 | -1 };

export interface NudgeKey {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
}

/** What a keydown nudges, or null when it isn't a nudge key. */
export function nudgeOf(e: NudgeKey): NudgeTarget | null {
  if (e.altKey || e.metaKey || e.ctrlKey) return null;
  switch (e.key) {
    case "ArrowUp":
      return e.shiftKey ? { prop: "height", dir: -1 } : { prop: "margin", side: "top", dir: -1 };
    case "ArrowDown":
      return e.shiftKey ? { prop: "height", dir: 1 } : { prop: "margin", side: "top", dir: 1 };
    case "ArrowLeft":
      return e.shiftKey ? { prop: "width", dir: -1 } : { prop: "margin", side: "left", dir: -1 };
    case "ArrowRight":
      return e.shiftKey ? { prop: "width", dir: 1 } : { prop: "margin", side: "left", dir: 1 };
    default:
      return null;
  }
}

export type NudgeResult =
  /** The new pending change (null: back to the element's own value, drop the pending change). */
  | { ok: true; change: StyleChange | null }
  /** Nothing to step to: end of the scale, or no tokens. `note` says why. */
  | { ok: false; note: string };

function describe(t: NudgeTarget): string {
  return t.prop === "margin" ? `${t.side} margin` : t.prop;
}

/**
 * One nudge step. `current` is the effective value (the pending one when there is one),
 * `original` the element's own computed value (stepping back to it drops the change).
 * An off-system value snaps to the nearest token in the direction pressed.
 */
export function nudgeStep(t: NudgeTarget, current: string, original: string, tokens: readonly Token[]): NudgeResult {
  const kind = t.prop === "margin" ? "spacing" : "size";
  if (!tokensFor(kind, tokens).length) {
    return { ok: false, note: `No ${kind} tokens to nudge ${describe(t)} through.` };
  }
  const end = `${describe(t)[0]!.toUpperCase()}${describe(t).slice(1)} is at the ${t.dir === 1 ? "largest" : "smallest"} ${kind} token; nudge stops here.`;
  if (t.prop === "margin") {
    const next = stepSide(current || "0px", t.side, tokens, t.dir);
    if (next === undefined) return { ok: false, note: end };
    return { ok: true, change: boxChange("margin", next, original, tokens) };
  }
  const tk = stepToken("size", current, tokens, t.dir);
  if (!tk) return { ok: false, note: end };
  return { ok: true, change: tokenChange(t.prop, tk.name) };
}

/** The shortcut-list lines for nudging (README, cheat sheet). */
export const NUDGE_HELP = [
  { keys: "↑ ↓ ← →", label: "Nudge: step top/left margin through spacing tokens" },
  { keys: "shift+↑ ↓ ← →", label: "Nudge: step height/width through size tokens" },
  { keys: "mod+alt+↑ ↓", label: "Move the selection before / after its sibling (moves the JSX, #340)" },
] as const;
