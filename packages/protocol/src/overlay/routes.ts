/** Overlay protocol: routes, data states and the canvas view. */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/**
 * Data states (#291): the app shows each one when the URL query parameter `query`
 * is set to that value (e.g. `?state=empty`); without it, the app shows live data.
 */
export const DataStatesSchema = z.object({
  query: z.string(),
  values: z.array(z.string()),
});
export type DataStates = z.infer<typeof DataStatesSchema>;

/**
 * UI → app: walk the selection to the nearest stamped ancestor (`parent`) or
 * back to the child it came from (`child`). Same as Alt+ArrowUp / Alt+ArrowDown
 * inside the app; the UI forwards those keys when focus is in its own window.
 */
export const NavigateMessageSchema = z.object({
  type: z.literal("inspa:navigate"),
  version: VersionSchema,
  to: z.enum(["parent", "child"]),
});
export type NavigateMessage = z.infer<typeof NavigateMessageSchema>;

/** App → UI (#264): the app's URL changed without a reload (client-side navigation). */
export const RouteMessageSchema = z.object({
  type: z.literal("inspa:route"),
  version: VersionSchema,
  /** `location.href` of the app. */
  url: z.string(),
  /** The `location.href` it left, when the overlay saw one (FR-8: a client-side redirect to sign-in is `from` → `url`). */
  from: z.string().optional(),
});
export type RouteMessage = z.infer<typeof RouteMessageSchema>;

/**
 * UI → app (#264): navigate. `path` (same-origin, starting with one `/`) is pushed
 * onto the app's history and announced with `popstate`; `to` walks the history.
 */
export const RouteGoMessageSchema = z.object({
  type: z.literal("inspa:route-go"),
  version: VersionSchema,
  path: z.string().optional(),
  to: z.enum(["back", "forward"]).optional(),
  /** With `path` (#291): replace the current history entry instead of pushing one. */
  replace: z.boolean().optional(),
});
export type RouteGoMessage = z.infer<typeof RouteGoMessageSchema>;

/** UI → app (#187): ask where the app is (URL and scroll). Answered with `inspa:view` to the asking origin. */
export const GetViewMessageSchema = z.object({
  type: z.literal("inspa:get-view"),
  version: VersionSchema,
});
export type GetViewMessage = z.infer<typeof GetViewMessageSchema>;

/** App → UI (#187): answer to `inspa:get-view`. */
export const ViewMessageSchema = z.object({
  type: z.literal("inspa:view"),
  version: VersionSchema,
  /** `location.href` of the app. */
  url: z.string(),
  scrollX: z.number(),
  scrollY: z.number(),
  /** Peek before (#1369): the primary selection's box in the viewport right now, when something is selected. */
  selected: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
});
export type ViewMessage = z.infer<typeof ViewMessageSchema>;

/**
 * UI → app (#187): scroll to this position. The overlay retries for a short
 * while (about 2 s) until the page is tall enough, since the app may still be rendering.
 */
export const GotoMessageSchema = z.object({
  type: z.literal("inspa:goto"),
  version: VersionSchema,
  scrollX: z.number(),
  scrollY: z.number(),
});
export type GotoMessage = z.infer<typeof GotoMessageSchema>;

/** UI → app (#272): post `inspa:view` to this origin whenever the URL or scroll changes (`on: false` stops). */
export const WatchViewMessageSchema = z.object({
  type: z.literal("inspa:watch-view"),
  version: VersionSchema,
  on: z.boolean(),
});
export type WatchViewMessage = z.infer<typeof WatchViewMessageSchema>;

/** App → UI (#299): every distinct `data-inspa-src` on the page, after `inspa:note-markers` and on change. */
export const PageSrcsMessageSchema = z.object({
  type: z.literal("inspa:page-srcs"),
  version: VersionSchema,
  url: z.string(),
  srcs: z.array(z.string()),
});
export type PageSrcsMessage = z.infer<typeof PageSrcsMessageSchema>;

/**
 * UI → app (#1374): ask which pages this page links to. Answered with `inspa:links` to the
 * asking origin. The canvas asks each page once on a project's first run, to draw arrows
 * between the screens that link to each other.
 */
export const GetLinksMessageSchema = z.object({
  type: z.literal("inspa:get-links"),
  version: VersionSchema,
});
export type GetLinksMessage = z.infer<typeof GetLinksMessageSchema>;

/** App → UI (#1374): answer to `inspa:get-links`. */
export const LinksMessageSchema = z.object({
  type: z.literal("inspa:links"),
  version: VersionSchema,
  /** `location.href` of the app. */
  url: z.string(),
  /**
   * The same-origin paths the anchors (`<a href>`, which is what router links render) in the
   * page's content point to: no query or hash, each once, in document order. With `nav`, at
   * most `MAX_PAGE_LINKS`.
   */
  links: z.array(z.string()),
  /** Paths that only the app's navigation (a `<nav>`, the page's header or footer) points to. */
  nav: z.array(z.string()),
});
export type LinksMessage = z.infer<typeof LinksMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const RoutesToUiMessageSchema = z.discriminatedUnion("type", [ViewMessageSchema, RouteMessageSchema, PageSrcsMessageSchema, LinksMessageSchema]);
export type RoutesToUiMessage = z.infer<typeof RoutesToUiMessageSchema>;
export const RoutesToOverlayMessageSchema = z.discriminatedUnion("type", [
  NavigateMessageSchema,
  GetViewMessageSchema,
  GotoMessageSchema,
  WatchViewMessageSchema,
  RouteGoMessageSchema,
  GetLinksMessageSchema,
]);
export type RoutesToOverlayMessage = z.infer<typeof RoutesToOverlayMessageSchema>;
