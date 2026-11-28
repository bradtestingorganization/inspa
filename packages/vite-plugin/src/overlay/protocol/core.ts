/** Inspa overlay protocol: shared building blocks (version, rects, sources, element info, handshake and mode). Re-exported by `../protocol.ts`; see its header for the rules. */

import type { DataStates } from "./routes.js";

export const PROTOCOL_VERSION = 1 as const;

/** Viewport-relative rectangle (CSS pixels, relative to the app's own window). */
export interface InspaRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Parsed `data-inspa-src="file:line:col"`. */
export interface InspaSource {
  /** Root-relative POSIX path, e.g. `src/billing/InvoiceTable.tsx`. */
  file: string;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
}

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
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "border-top-width",
  "border-top-style",
  "border-top-color",
  "box-shadow",
] as const;

/** Property → computed value, for `STYLE_PROPERTIES`. */
export type InspaStyles = Record<string, string>;

/** JSON-safe props snapshot. Functions become `"[function]"`, React elements `"[element]"`. */
export type InspaProps = Record<string, unknown>;

/** Everything the overlay knows about one stamped element. */
/**
 * #1611: set on an element that has no source of its own. Its `src` is then the USAGE that
 * rendered it: the place in the project's own files where the component it belongs to is used
 * (`<Button ...>` in src/App.tsx), which is what an edit changes. Never an element around it.
 */
export interface InspaUsageOf {
  /** The component used at `src`, e.g. `Button`. */
  component: string;
  /**
   * Where the element itself is written: `outside` (a file outside the project folder, e.g. a
   * sibling package of a workspace: `definedIn`), `package` (an installed package: `package`),
   * or `unknown` (nothing records it: `createElement`, `cloneElement`, a prebuilt library).
   */
  from: "outside" | "package" | "unknown";
  /** With `outside`: the file, as a path from the project root (`../../packages/ui/src/Button.tsx`). */
  definedIn?: string;
  /** With `package`: its name (`@mui/material`). */
  package?: string;
  /**
   * With `unknown` (#1704): `unread-stack` when the element IS written in the project, but the
   * browser's stack has no frame of its JSX call (WebKit leaves it out for JSX a function returns),
   * so where in the file is not known. Absent: nothing records where it is written.
   */
  reason?: "unread-stack";
  /**
   * With `reason` (#1704, QA on PR #1773): the engine of the page, from its user agent. In WebKit the
   * stack has no frame of the call; in Chrome and Firefox it has one that could not be proven.
   */
  engine?: "chromium" | "firefox" | "webkit" | "unknown";
}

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
    ...(o.from === "unknown" && o.reason === "unread-stack" && (o.engine === "chromium" || o.engine === "firefox" || o.engine === "webkit" || o.engine === "unknown") ? { engine: o.engine } : {}),
  };
}

export interface InspaElementInfo {
  /** Raw `data-inspa-src` value: `file:line:col`. */
  src: string;
  /** Parsed `src`, or null if it was malformed. */
  source: InspaSource | null;
  /** `data-inspa-component`, e.g. `InvoiceTable`. */
  component: string;
  /** `data-inspa-usage` (call site of a composite like `<Button>`), if any. */
  usage?: string;
  /** #1611: the element has no source of its own, and `src` is the usage that rendered it. */
  usageOf?: InspaUsageOf;
  /**
   * For the files of `src` and `usage`, the identity of the text these locations were checked against
   * (`{ "src/A.tsx": "<hash>" }`): the runtime lookup's (#1422), or on a page of the build plugin the
   * text its modules were compiled from (#1586). The server holds the shared selection to it.
   */
  rev?: Record<string, string>;
  /**
   * Runtime source lookup only (#1422): what is written at `src`, in the text that location was read
   * against: the JSX tag name and the identity of the source that starts there. Sent back with every
   * edit; the server refuses the edit when the file does not have that at the claimed place.
   */
  mark?: { tag: string; text: string };
  /** The same for `usage`. */
  usageMark?: { tag: string; text: string };
  /**
   * Runtime source lookup only (#1422): the selection token of `src` and of `usage`, by location:
   * `{ "src/A.tsx:42:5": "src/A.tsx:42:5#<rev>.<mark>" }`. A token binds the location, the text of
   * the file it was read against and what is written there, as they were when this element was
   * described; it is never changed afterwards. The UI sends the token in place of the location
   * with every request, and the server refuses a location whose token does not hold of the file.
   * A location with no entry has no token: it cannot be proven.
   */
  tokens?: Record<string, string>;
  /** Lower-case DOM tag name, e.g. `td`. */
  tag: string;
  /** Props of the nearest React component instance (best effort, may be `{}`). */
  props: InspaProps;
  /** Element box in the app's viewport. */
  rect: InspaRect;
  /** The label the overlay shows: `<InvoiceTable> src/billing/InvoiceTable.tsx:42`, or for a usage (`usageOf`) `Button, used in src/App.tsx:12`. */
  label: string;
  /** First ~80 characters of the element's text, whitespace collapsed. */
  text: string;
  /** Computed styles (`STYLE_PROPERTIES`); sent with `inspa:select` (#188), not with hovers. */
  styles?: InspaStyles;
}

/** Sent once when the overlay is installed. The UI should answer with `inspa:mode`. */
export interface ReadyMessage {
  type: "inspa:ready";
  version: typeof PROTOCOL_VERSION;
  /** `location.href` of the app. */
  url: string;
  /** Data states (#291) the app declared in the plugin options, if any. */
  dataStates?: DataStates;
  /** Where the page's source stamps come from (#1420), when the page is already rendered at install. Absent: not known yet, an `inspa:source` follows. */
  source?: StampSource;
  /** The page's React major version (#1420), when it could be told. */
  react?: number;
}

/**
 * Where a page's `data-inspa-src` stamps come from (#1420): the build `plugin`; the `runtime`
 * source lookup (./../runtime-source, no plugin in the app); or `none`: no element on the page
 * can be traced to a source file, so nothing can be selected.
 */
export type StampSource = "plugin" | "runtime" | "none";

/**
 * App → UI (#1420): which source path is active, sent once it is known (after the app's first
 * render) unless `inspa:ready` already said the same, and again if it changes (`none` becomes
 * `runtime` when a later render brings elements with a source). No page content: sent like `inspa:ready`.
 */
export interface SourceMessage {
  type: "inspa:source";
  version: typeof PROTOCOL_VERSION;
  source: StampSource;
  /** The page's React major version, when it could be told (from the DevTools hook, else the fibers' shape, where 18 also covers 17). */
  react?: number;
  /** With `none`: one plain sentence saying why, for the UI and `doctor` to show as it is. */
  detail?: string;
}

/**
 * App → UI (#1372): Vite applied a hot update in the app frame. Sent by the plugin's client module
 * (not the overlay), so it only exists on a Vite dev server. The UI passes it to the server, which
 * times "hot reload seen" for the edit that caused it. A full reload shows up as a new `inspa:ready`.
 */
export const HOT_UPDATE_MESSAGE = "inspa:hot-update";
export interface HotUpdateMessage {
  type: typeof HOT_UPDATE_MESSAGE;
  version: typeof PROTOCOL_VERSION;
}

/** How a click in the app is interpreted. */
export type OverlayMode = "edit" | "design" | "comment" | "off";
export const OVERLAY_MODES: readonly OverlayMode[] = ["edit", "design", "comment", "off"];

/**
 * UI → app: set the overlay mode. While not `off`, the app's own clicks are blocked.
 * `mode` wins when present; otherwise `on: true` means `edit` and `on: false` means `off`.
 */
export interface ModeMessage {
  type: "inspa:mode";
  version: typeof PROTOCOL_VERSION;
  on: boolean;
  mode?: OverlayMode;
}

/**
 * UI → app: the parent introduces itself. The overlay remembers `event.origin`
 * and from then on sends `inspa:pin` only there. Answer `inspa:ready` with it.
 */
export interface HelloMessage {
  type: "inspa:hello";
  version: typeof PROTOCOL_VERSION;
}

/**
 * UI → app (Ink v8 focus): say `inspa:ready` again. The editor took over a frame the canvas had already loaded
 * (focusing a screen keeps it on the canvas, with no reload), so it never saw the first one.
 */
export interface AnnounceMessage {
  type: "inspa:announce";
  version: typeof PROTOCOL_VERSION;
}

/**
 * App → UI (#270): a workspace shortcut pressed while focus is inside the app. The UI handles
 * it as if it was pressed in its own window (⌘K palette, ⌘Z undo, zoom, viewport presets…).
 */
export interface KeyMessage {
  type: "inspa:key";
  version: typeof PROTOCOL_VERSION;
  key: string;
  meta: boolean;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /** The key was released. Only sent for the keys that are held, not pressed: `b` (Peek before, #1369) and `q` (the wheel, #1360). */
  up?: boolean;
  /**
   * The wheel (#1360), with `q` going down: where the pointer is in the app's viewport (CSS px),
   * and the stamped element under it, so the wheel opens at the pointer and names that element.
   */
  at?: KeyPointer;
}

/** Where the pointer was when a held key went down inside the app (#1360). */
export interface KeyPointer {
  x: number;
  y: number;
  /** The stamped element under the pointer: its layers-tree id (`inspa:select-node` selects it). */
  nodeId?: string;
  /** `<InvoiceTable>` or the tag, for the wheel's centre. */
  label?: string;
  /** It is the root of a component instance (it has a call site): Open goes into the component. */
  instance?: boolean;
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
 * Interact. Never while typing in the app's own fields.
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
  if (e.metaKey || e.ctrlKey) return ["k", "z", "y", "d", "Enter", "0", "=", "+", "-", "_", "`"].includes(key);
  if (overlayActive && e.shiftKey && key === "a") return true;
  // Tree navigation (#504): Enter / Shift+Enter / \\ / Tab / Shift+Tab move the selection.
  // Tab only with a selection, or focus could never leave the canvas (#1037).
  if (overlayActive && key === "Tab") return hasSelection;
  if (overlayActive && ["Enter", "\\"].includes(key)) return true;
  // `/` opens the omnibar (#1357), as ⌘K does, when no field of the app has focus.
  // L locks the selection from the agent (Ink v8).
  return overlayActive && ["1", "2", "3", "4", "?", "/", "n", "i", "p", "f", "\\", "t", "q", "l", "Delete", "Backspace"].includes(key);
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type CoreToUiMessage = ReadyMessage | KeyMessage | SourceMessage;
export type CoreToOverlayMessage = HelloMessage | AnnounceMessage | ModeMessage;
