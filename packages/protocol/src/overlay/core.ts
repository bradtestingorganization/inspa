/** Overlay protocol: shared building blocks (rects, sources, element info, handshake and mode). */

import { z } from "zod";
import { HOT_UPDATE_MESSAGE, OVERLAY_MODES } from "./constants.js";
import { DataStatesSchema } from "./routes.js";
import { VersionSchema } from "./version.js";

/** Viewport-relative rectangle (CSS pixels, relative to the app's own window). */
export const InspaRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type InspaRect = z.infer<typeof InspaRectSchema>;

/** Parsed `data-inspa-src="file:line:col"`. */
export const InspaSourceSchema = z.object({
  /** Root-relative POSIX path, e.g. `src/billing/InvoiceTable.tsx`. */
  file: z.string(),
  /** 1-based. */
  line: z.number(),
  /** 1-based. */
  column: z.number(),
});
export type InspaSource = z.infer<typeof InspaSourceSchema>;

/** Property → computed value, for `STYLE_PROPERTIES`. */
export const InspaStylesSchema = z.record(z.string(), z.string());
export type InspaStyles = z.infer<typeof InspaStylesSchema>;

/** JSON-safe props snapshot. Functions become `"[function]"`, React elements `"[element]"`. */
export const InspaPropsSchema = z.record(z.string(), z.unknown());
export type InspaProps = z.infer<typeof InspaPropsSchema>;

/**
 * #1611: set on an element that has no source of its own. Its `src` is then the USAGE that
 * rendered it: the place in the project's own files where the component it belongs to is used
 * (`<Button ...>` in src/App.tsx), which is what an edit changes. Never an element around it.
 */
export const InspaUsageOfSchema = z.object({
  /** The component used at `src`, e.g. `Button`. */
  component: z.string(),
  /**
   * Where the element itself is written: `outside` (a file outside the project folder, e.g. a
   * sibling package of a workspace: `definedIn`), `package` (an installed package: `package`),
   * or `unknown` (nothing records it: `createElement`, `cloneElement`, a prebuilt library).
   */
  from: z.enum(["outside", "package", "unknown"]),
  /** With `outside`: the file, as a path from the project root (`../../packages/ui/src/Button.tsx`). */
  definedIn: z.string().optional(),
  /** With `package`: its name (`@mui/material`). */
  package: z.string().optional(),
  /**
   * With `unknown` (#1704): `unread-stack` when the element IS written in the project, but the
   * browser's stack has no frame of its JSX call (WebKit leaves it out for JSX a function returns),
   * so where in the file is not known. Absent: nothing records where it is written.
   */
  reason: z.literal("unread-stack").optional(),
  /**
   * With `reason` (#1704, QA on PR #1773): the engine of the page, from its user agent. In WebKit the
   * stack has no frame of the call; in Chrome and Firefox it has one that could not be proven.
   */
  engine: z.enum(["chromium", "firefox", "webkit", "unknown"]).optional(),
});
export type InspaUsageOf = z.infer<typeof InspaUsageOfSchema>;

/** What is written at a location (#1422): the JSX tag name and the identity of the source that starts there. */
const MarkSchema = z.object({ tag: z.string(), text: z.string() });

/** Everything the overlay knows about one stamped element. */
export const InspaElementInfoSchema = z.object({
  /** Raw `data-inspa-src` value: `file:line:col`. */
  src: z.string(),
  /** Parsed `src`, or null if it was malformed. */
  source: InspaSourceSchema.nullable(),
  /** `data-inspa-component`, e.g. `InvoiceTable`. */
  component: z.string(),
  /** `data-inspa-usage` (call site of a composite like `<Button>`), if any. */
  usage: z.string().optional(),
  /** #1611: the element has no source of its own, and `src` is the usage that rendered it. */
  usageOf: InspaUsageOfSchema.optional(),
  /**
   * For the files of `src` and `usage`, the identity of the text these locations were checked against
   * (`{ "src/A.tsx": "<hash>" }`): the runtime lookup's (#1422), or on a page of the build plugin the
   * text its modules were compiled from (#1586). The server holds the shared selection to it.
   */
  rev: z.record(z.string(), z.string()).optional(),
  /**
   * Runtime source lookup only (#1422): what is written at `src`, in the text that location was read
   * against: the JSX tag name and the identity of the source that starts there. Sent back with every
   * edit; the server refuses the edit when the file does not have that at the claimed place.
   */
  mark: MarkSchema.optional(),
  /** The same for `usage`. */
  usageMark: MarkSchema.optional(),
  /**
   * Runtime source lookup only (#1422): the selection token of `src` and of `usage`, by location:
   * `{ "src/A.tsx:42:5": "src/A.tsx:42:5#<rev>.<mark>" }`. A token binds the location, the text of
   * the file it was read against and what is written there, as they were when this element was
   * described; it is never changed afterwards. The UI sends the token in place of the location
   * with every request, and the server refuses a location whose token does not hold of the file.
   * A location with no entry has no token: it cannot be proven.
   */
  tokens: z.record(z.string(), z.string()).optional(),
  /** Lower-case DOM tag name, e.g. `td`. */
  tag: z.string(),
  /** Props of the nearest React component instance (best effort, may be `{}`). */
  props: InspaPropsSchema,
  /** Element box in the app's viewport. */
  rect: InspaRectSchema,
  /** The label the overlay shows: `<InvoiceTable> src/billing/InvoiceTable.tsx:42`, or for a usage (`usageOf`) `Button, used in src/App.tsx:12`. */
  label: z.string(),
  /** First ~80 characters of the element's text, whitespace collapsed. */
  text: z.string(),
  /** Computed styles (`STYLE_PROPERTIES`); sent with `inspa:select` (#188), not with hovers. */
  styles: InspaStylesSchema.optional(),
});
export type InspaElementInfo = z.infer<typeof InspaElementInfoSchema>;

/**
 * Where a page's `data-inspa-src` stamps come from (#1420): the build `plugin`; the `runtime`
 * source lookup (no plugin in the app); or `none`: no element on the page can be traced to a
 * source file, so nothing can be selected.
 */
export const StampSourceSchema = z.enum(["plugin", "runtime", "none"]);
export type StampSource = z.infer<typeof StampSourceSchema>;

/** Sent once when the overlay is installed. The UI should answer with `inspa:mode`. */
export const ReadyMessageSchema = z.object({
  type: z.literal("inspa:ready"),
  version: VersionSchema,
  /** `location.href` of the app. */
  url: z.string(),
  /** Data states (#291) the app declared in the plugin options, if any. */
  dataStates: DataStatesSchema.optional(),
  /** Where the page's source stamps come from (#1420), when the page is already rendered at install. Absent: not known yet, an `inspa:source` follows. */
  source: StampSourceSchema.optional(),
  /** The page's React major version (#1420), when it could be told. */
  react: z.number().optional(),
});
export type ReadyMessage = z.infer<typeof ReadyMessageSchema>;

/**
 * App → UI (#1420): which source path is active, sent once it is known (after the app's first
 * render) unless `inspa:ready` already said the same, and again if it changes (`none` becomes
 * `runtime` when a later render brings elements with a source). No page content: sent like `inspa:ready`.
 */
export const SourceMessageSchema = z.object({
  type: z.literal("inspa:source"),
  version: VersionSchema,
  source: StampSourceSchema,
  /** The page's React major version, when it could be told (from the DevTools hook, else the fibers' shape, where 18 also covers 17). */
  react: z.number().optional(),
  /** With `none`: one plain sentence saying why, for the UI and `doctor` to show as it is. */
  detail: z.string().optional(),
});
export type SourceMessage = z.infer<typeof SourceMessageSchema>;

/**
 * App → UI (#1372): Vite applied a hot update in the app frame. Sent by the plugin's client module
 * (not the overlay), so it only exists on a Vite dev server. The UI passes it to the server, which
 * times "hot reload seen" for the edit that caused it. A full reload shows up as a new `inspa:ready`.
 */
export const HotUpdateMessageSchema = z.object({
  type: z.literal(HOT_UPDATE_MESSAGE),
  version: VersionSchema,
});
export type HotUpdateMessage = z.infer<typeof HotUpdateMessageSchema>;

/** App → UI: the page took an update from its dev server, of any kind, and has drawn it. */
export const RedrawnMessageSchema = z.object({
  type: z.literal("inspa:redrawn"),
  version: VersionSchema,
});
export type RedrawnMessage = z.infer<typeof RedrawnMessageSchema>;

/** How a click in the app is interpreted (`OVERLAY_MODES`). */
export const OverlayModeSchema = z.enum(OVERLAY_MODES);
export type OverlayMode = z.infer<typeof OverlayModeSchema>;

/**
 * UI → app: set the overlay mode. While not `off`, the app's own clicks are blocked.
 * `mode` wins when present; otherwise `on: true` means `edit` and `on: false` means `off`.
 */
export const ModeMessageSchema = z.object({
  type: z.literal("inspa:mode"),
  version: VersionSchema,
  on: z.boolean(),
  mode: OverlayModeSchema.optional(),
});
export type ModeMessage = z.infer<typeof ModeMessageSchema>;

/**
 * UI → app: the parent introduces itself. The overlay remembers `event.origin`
 * and from then on sends `inspa:pin` only there. Answer `inspa:ready` with it.
 */
export const HelloMessageSchema = z.object({
  type: z.literal("inspa:hello"),
  version: VersionSchema,
});
export type HelloMessage = z.infer<typeof HelloMessageSchema>;

/**
 * UI → app (Ink v8 focus): say `inspa:ready` again. The editor took over a frame the canvas had already loaded
 * (focusing a screen keeps it on the canvas, with no reload), so it never saw the first one.
 */
export const AnnounceMessageSchema = z.object({
  type: z.literal("inspa:announce"),
  version: VersionSchema,
});
export type AnnounceMessage = z.infer<typeof AnnounceMessageSchema>;

/** Where the pointer was when a held key went down inside the app (#1360). */
export const KeyPointerSchema = z.object({
  x: z.number(),
  y: z.number(),
  /** The stamped element under the pointer: its layers-tree id (`inspa:select-node` selects it). */
  nodeId: z.string().optional(),
  /** `<InvoiceTable>` or the tag, for the wheel's centre. */
  label: z.string().optional(),
  /** It is the root of a component instance (it has a call site): Open goes into the component. */
  instance: z.boolean().optional(),
});
export type KeyPointer = z.infer<typeof KeyPointerSchema>;

/**
 * App → UI (#270): a workspace shortcut pressed while focus is inside the app. The UI handles
 * it as if it was pressed in its own window (⌘K palette, ⌘Z undo, zoom, viewport presets…).
 */
export const KeyMessageSchema = z.object({
  type: z.literal("inspa:key"),
  version: VersionSchema,
  key: z.string(),
  meta: z.boolean(),
  ctrl: z.boolean(),
  shift: z.boolean(),
  alt: z.boolean(),
  /** The key was released. Only sent for the keys that are held, not pressed: `b` (Peek before, #1369) and `q` (the wheel, #1360). */
  up: z.boolean().optional(),
  /**
   * The wheel (#1360), with `q` going down: where the pointer is in the app's viewport (CSS px),
   * and the stamped element under it, so the wheel opens at the pointer and names that element.
   */
  at: KeyPointerSchema.optional(),
});
export type KeyMessage = z.infer<typeof KeyMessageSchema>;

/**
 * App → UI (master doc › E06 OV-14, #314): a ⌘/Ctrl-click inside the app while the overlay is in mode `off`
 * (Interact, where the app takes plain clicks). The app never sees it: the overlay keeps the press, the release and
 * the click from it and posts this once, on the click, so the editor can select at that point ("⌘-click selects").
 * Only the primary button, without Alt, and only inside a frame. `x`/`y` are the app's viewport CSS px, as
 * `inspa:boxes` measures them, so the editor can hit-test its own box tree (`meta` asks for the deepest element).
 */
export const ClickMessageSchema = z.object({
  type: z.literal("inspa:click"),
  version: VersionSchema,
  x: z.number(),
  y: z.number(),
  meta: z.boolean(),
  ctrl: z.boolean(),
  shift: z.boolean(),
  /** The stamped element under the point (its `data-inspa-src`), or null over unstamped content. */
  src: z.string().nullable(),
  /** `<Component>` or the tag of that element, or null. */
  label: z.string().nullable(),
});
export type ClickMessage = z.infer<typeof ClickMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const CoreToUiMessageSchema = z.discriminatedUnion("type", [
  ReadyMessageSchema,
  KeyMessageSchema,
  ClickMessageSchema,
  SourceMessageSchema,
  RedrawnMessageSchema,
]);
export type CoreToUiMessage = z.infer<typeof CoreToUiMessageSchema>;
export const CoreToOverlayMessageSchema = z.discriminatedUnion("type", [HelloMessageSchema, AnnounceMessageSchema, ModeMessageSchema]);
export type CoreToOverlayMessage = z.infer<typeof CoreToOverlayMessageSchema>;
