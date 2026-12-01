/**
 * V3-04 Focus and keyboard, the pure half (master doc › V3-04): which of the five regions comes next on F6, which
 * action a key means where focus is, and which one rung of the Esc ladder a press takes. No DOM here, so it is unit
 * tested directly (focus.test.ts, keys.test.ts); regions.tsx is the DOM half.
 */

/** The five regions, in F6 order (V3-04 › Anatomy › Regions). */
export type Region = "banner" | "panels" | "canvas" | "inspector" | "composer";
export const REGIONS: readonly Region[] = ["banner", "panels", "canvas", "inspector", "composer"];

/**
 * F6 (⇧F6 with `back`): the region after `current` that is open, wrapping round; closed regions are skipped. From no
 * region, the first open one (the last, going back). Null when none is open.
 */
export function nextRegion(current: Region | null, open: Iterable<Region>, back = false): Region | null {
  const on = new Set(open);
  const n = REGIONS.length;
  const step = back ? -1 : 1;
  const at = current === null ? (back ? 0 : n - 1) : REGIONS.indexOf(current);
  for (let k = 1; k <= n; k++) {
    const r = REGIONS[(((at + step * k) % n) + n) % n]!;
    if (on.has(r)) return r;
  }
  return null;
}

/** Where keyboard focus is, as far as keys go: a region, or a text field that owns the keys. */
export type KeyFocus = "canvas" | "composer-input" | "inspector-field" | "chrome";

/** What a key means (V3-04 › Keys). Null: the key isn't the editor's there (a field types it, a button takes it). */
export type KeyAction =
  | "nextSibling"
  | "prevSibling"
  | "child"
  | "parent"
  | "acceptSuggestion"
  | "send"
  | "newLine"
  | "nextRegion"
  | "prevRegion"
  | "escape"
  | "shortcuts"
  | `tool:${"select" | "sketch" | "comment" | "frame" | "lock"}`;

export interface KeyLike {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
}

/** Single letters (V3-04 › Keys: "V, P, C, F, L, ?"), only where no text field has focus. */
const LETTERS: Readonly<Record<string, KeyAction>> = { v: "tool:select", p: "tool:sketch", c: "tool:comment", f: "tool:frame", l: "tool:lock" };

/**
 * V3-04 "keys follow focus": the canvas walks the element tree with Tab and ↵ and takes single letters as tools; the
 * composer's input owns ↵, ⇧↵, Tab and letters; an inspector field types its letters. F6 and Esc work everywhere.
 */
export function routeKey(e: KeyLike, focus: KeyFocus): KeyAction | null {
  const cmd = !!(e.metaKey || e.ctrlKey);
  if (e.key === "F6" && !cmd && !e.altKey) return e.shiftKey ? "prevRegion" : "nextRegion";
  if (e.key === "Escape") return "escape";
  if (cmd || e.altKey) return null;
  switch (focus) {
    case "canvas":
      if (e.key === "Tab") return e.shiftKey ? "prevSibling" : "nextSibling";
      if (e.key === "Enter") return e.shiftKey ? "parent" : "child";
      break;
    case "composer-input":
      if (e.key === "Tab") return "acceptSuggestion";
      if (e.key === "Enter") return e.shiftKey ? "newLine" : "send";
      return null;
    case "inspector-field":
      return null;
    case "chrome":
      // Tab and ↵ are the focused control's (next control, press it).
      if (e.key === "Tab" || e.key === "Enter") return null;
      break;
  }
  if (e.key === "?") return "shortcuts";
  if (e.key.length === 1 && !e.shiftKey) return LETTERS[e.key.toLowerCase()] ?? null;
  return null;
}

/** What is up when Esc is pressed. */
export interface EscState {
  /** A menu, popover, tooltip, the shortcut sheet or a token picker is open. */
  surface: boolean;
  /** A field is being edited, or the composer is open. */
  field: boolean;
  /** A frame is focused (F) or a tool other than Select is on. */
  mode: boolean;
  /** Something is selected. */
  selection: boolean;
}

export type EscRung = "close-surface" | "leave-field" | "leave-mode" | "clear-selection";

/** V3-04 › The Esc ladder: one press takes exactly one rung, the top one that applies. Null: nothing to step back from. */
export function escRung(s: EscState): EscRung | null {
  if (s.surface) return "close-surface";
  if (s.field) return "leave-field";
  if (s.mode) return "leave-mode";
  if (s.selection) return "clear-selection";
  return null;
}
