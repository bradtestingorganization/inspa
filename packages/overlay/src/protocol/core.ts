/**
 * Inspa overlay protocol: shared building blocks (version, rects, sources, element info, handshake and mode).
 * Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/core.ts) and their types
 * are re-exported here, and the constants the schemas are built from come from the zod-free
 * `@inspa/protocol/overlay/constants` (#51). This file keeps what the overlay runs: its own constants and the helpers.
 */

import { FRAME_STATE_PARAM, HOT_UPDATE_MESSAGE, OVERLAY_MODES, PROTOCOL_VERSION } from "@inspa/protocol/overlay/constants";
import type { InspaUsageOf, KeyPointer } from "@inspa/protocol";

export type {
  AnnounceMessage,
  ClickMessage,
  CoreToOverlayMessage,
  CoreToUiMessage,
  HelloMessage,
  HotUpdateMessage,
  InspaElementInfo,
  InspaProps,
  InspaRect,
  InspaSource,
  InspaStyles,
  InspaUsageOf,
  KeyMessage,
  KeyPointer,
  ModeMessage,
  OverlayMode,
  ReadyMessage,
  SourceMessage,
  StampSource,
} from "@inspa/protocol";

/**
 * `HOT_UPDATE_MESSAGE` (#1372): the `type` of the message Vite's hot updates send from the app frame. Sent by the
 * plugin's client module (not the overlay), so it only exists on a Vite dev server. The UI passes it to the server,
 * which times "hot reload seen" for the edit that caused it. A full reload shows up as a new `inspa:ready`.
 * `OVERLAY_MODES`: how a click in the app is interpreted.
 * `FRAME_STATE_PARAM` (#440): the frame URL's state parameter (`?__inspa_state=empty`), recorded in a pinned state's recipe.
 */
export { FRAME_STATE_PARAM, HOT_UPDATE_MESSAGE, OVERLAY_MODES, PROTOCOL_VERSION };

/**
 * Computed styles the overlay reports (#188), in this order: size, spacing,
 * colours, typography, radius, border. Kebab-case, as `getComputedStyle` names them.
 */
export const STYLE_PROPERTIES = [
  "width",
  "height",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "gap",
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-transform",
  "text-align",
  "opacity",
  "filter",
  "backdrop-filter",
  "display",
  // OV-2 (#314): with `display`, tells the editor whether an element can be resized (handles only where it can).
  "position",
  "flex-direction",
  "align-items",
  "justify-content",
  "flex-wrap",
  "grid-template-columns",
  "grid-template-rows",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "border-top-width",
  "border-top-style",
  "border-top-color",
  "box-shadow",
] as const;

/** Keep only a well-formed {@link InspaUsageOf} from an untrusted value. */
export function parseUsageOf(v: unknown): InspaUsageOf | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.component !== "string" || !o.component || o.component.length > 200) return undefined;
  if (o.from !== "outside" && o.from !== "package" && o.from !== "unknown") return undefined;
  const short = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 1024 && !/[\r\n]/.test(x);
  return {
    component: o.component,
    from: o.from,
    ...(o.from === "outside" && short(o.definedIn) ? { definedIn: o.definedIn } : {}),
    ...(o.from === "package" && short(o.package) ? { package: o.package } : {}),
    ...(o.from === "unknown" && o.reason === "unread-stack" ? { reason: "unread-stack" as const } : {}),
    ...(o.from === "unknown" &&
    o.reason === "unread-stack" &&
    (o.engine === "chromium" || o.engine === "firefox" || o.engine === "webkit" || o.engine === "unknown")
      ? { engine: o.engine }
      : {}),
  };
}

/** Keep only a well-formed {@link KeyPointer} from an untrusted message. */
export function parseKeyPointer(v: unknown): KeyPointer | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.x !== "number" || typeof o.y !== "number" || !Number.isFinite(o.x) || !Number.isFinite(o.y)) return undefined;
  return {
    x: o.x,
    y: o.y,
    ...(typeof o.nodeId === "string" && o.nodeId ? { nodeId: o.nodeId } : {}),
    ...(typeof o.label === "string" && o.label ? { label: o.label.slice(0, 80) } : {}),
    ...(o.instance === true ? { instance: true } : {}),
  };
}

/** The wheel (#1360): the key held to open the omnibar's verbs at the pointer. */
export function isWheelKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey?: boolean }): boolean {
  return e.key.toLowerCase() === "q" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
}

/** Peek before (#1369): the key held to see the current change's before shot over the app. */
export function isPeekKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey?: boolean }): boolean {
  return e.key === "\\" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
}

/**
 * Whether the overlay forwards this keydown to the UI (#270). Modifier shortcuts (⌘/Ctrl +
 * K, Z, Y, D, Enter, 0, =, +, −) always; the bare keys 1/2/3 (viewport presets), `?` (cheat
 * sheet), `/` (the omnibar, #1357), `n` (Note tool, #299), Shift+A (Wrap in stack, #367), Shift+Cmd/Ctrl+G (Unwrap, #491), `i` (Eyedropper, #382),
 * `b` (Peek before, #1369: its release is forwarded too, see `isPeekKey`), `t` (Create a ticket, #1359),
 * `q` (the wheel, #1360: held, so its release is forwarded too, see `isWheelKey`) and
 * Delete/Backspace (delete the selection, #381) only while the overlay is in a select/design mode,
 * so the app keeps its own keys in
 * Interact. Bare `v` (the Select tool, OV-14) and ⇧⌘S (pin this state, FR-10) in every mode, Interact included.
 * Never while typing in the app's own fields.
 *
 * Tab / Shift+Tab (next / previous sibling, #504) only while something is selected
 * (`hasSelection`): with nothing selected they move focus through the app and out of the frame
 * as usual, so the canvas is never a keyboard trap (#1037, WCAG 2.1.2). Esc clears the selection
 * (handled by the overlay itself), after which Tab leaves the canvas.
 */
export function forwardsKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey?: boolean; target?: unknown },
  overlayActive: boolean,
  hasSelection = true,
): boolean {
  const t = e.target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return false;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // Copy / paste style (#306): ⌥⌘C / ⌥⌘V (⌥ makes them ç / √ on a Mac), Ctrl+Alt+C / V.
  // Select matching (#445): ⌥⌘A (å on a Mac), Ctrl+Alt+A.
  // Tidy up (#492): ⌥⇧T (ˇ on a Mac), Alt+Shift+T, only while selecting.
  if (e.altKey && !e.metaKey && !e.ctrlKey) return overlayActive && !!e.shiftKey && ["t", "ˇ"].includes(key);
  if (e.altKey) return (e.metaKey || e.ctrlKey) && ["c", "v", "ç", "√", "a", "å"].includes(key);
  // Unwrap (#491): ⇧⌘G / Shift+Ctrl+G (Cmd+Shift+G is "find previous" in the browser otherwise).
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && key === "g") return true;
  // Pin this state (FR-10, OV-14): ⇧⌘S / Shift+Ctrl+S, mostly pressed in Interact after opening a modal. Plain ⌘S stays the browser's.
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && key === "s") return true;
  if (e.metaKey || e.ctrlKey) return ["k", "z", "y", "d", "Enter", "0", "=", "+", "-", "_", "`"].includes(key);
  if (overlayActive && e.shiftKey && key === "a") return true;
  // V, the Select tool (OV-14 "V back"), in any mode: in Interact (mode off) the app's frame has the keyboard, and
  // this is the key that takes it back. Still never from the app's fields (checked above).
  if (key === "v" && !e.shiftKey) return true;
  // A bare Esc nothing in the overlay used (no selection) goes to the UI, so a pane's compare view closes (#630).
  if (key === "Escape" && !e.shiftKey) return !hasSelection;
  // Tree navigation (#504): Enter / Shift+Enter / \\ / Tab / Shift+Tab move the selection.
  // Tab only with a selection, or focus could never leave the canvas (#1037).
  if (overlayActive && key === "Tab") return hasSelection;
  if (overlayActive && ["Enter", "\\"].includes(key)) return true;
  // `/` opens the omnibar (#1357), as ⌘K does, when no field of the app has focus.
  // L locks the selection from the agent (Ink v8).
  return overlayActive && ["1", "2", "3", "4", "?", "/", "n", "i", "p", "f", "\\", "t", "q", "l", "Delete", "Backspace"].includes(key);
}
