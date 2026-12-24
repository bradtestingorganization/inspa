/**
 * The frame menu's items (FR-11; master doc › E04 Frames, the "Every part, specified" row and anatomy callout 5), pure
 * so they test without a DOM: which rows show for a frame, in which order, and which are live.
 *
 * Every row calls a `FrameCommands` slot. A slot the host leaves out still shows its row, with `aria-disabled` and
 * the "Coming in the new editor" tooltip, so the menu's shape never jumps as the slices land. Focus is the
 * editor's own (it calls the F flight, #405), so it is live without a host slot.
 *
 * The rows and their order are the board's FR-11 row. Simple (SY-3) has no Copy URL and no Compare with main. Make it
 * real (FR-19) shows only on an explore draft or a proposal. An explore draft gets the two places E15 names: "moves it
 * into inspa/drafts/ or onto a route", as "Make it real in Drafts" and "Make it real on a page". An explore draft is
 * free to throw away (DX-6): its Remove reads "Throw away", and one in a set of several also offers "Throw away the set".
 *
 * Size and Theme lead the menu while the header has no room for their chips (compact, under 440 px of frame on
 * screen; #1412, AU-4): each row says the current value and opens that chip's own menu in its place, so picking a
 * size or a theme works the same from ⋯ or a right-click at any zoom. Theme only where the theme chip would show.
 */
import type { FrameCommands } from "./commands.js";
import { COMING_SOON } from "./commands.js";
import type { ExploreOrigin } from "./facts.js";

export type FrameMenuItemId =
  | "size"
  | "theme"
  | "focus"
  | "openInChrome"
  | "shareLink"
  | "copyUrl"
  | "picture"
  | "compareWithMain"
  | "comment"
  | "fillSample"
  | "slowData"
  | "duplicateAsDraft"
  | "reload"
  | "makeRealOnto"
  | "makeReal"
  | "makeRealPage"
  | "lockFromAgents"
  | "remove"
  | "deletePage"
  | "deletePrototype"
  | "deleteVersion"
  | "throwAwaySet";

export interface FrameMenuItem {
  id: FrameMenuItemId;
  label: string;
  /** The key shown on the right (kbd text), if the row has one. */
  keys?: string;
  /** The current value shown on the right, muted ("Desktop · 1280" for Size). */
  hint?: string;
  /** The row opens a menu of its own (Size, Theme). */
  submenu?: boolean;
  /** Not live yet: drawn with aria-disabled and `title`. */
  disabled: boolean;
  /** The tooltip of a disabled row. */
  title?: string;
  /** A row that starts a new group: a .v-sep goes above it. */
  sep?: boolean;
  /** Danger text (Remove from canvas). */
  danger?: boolean;
}

/** Which FrameCommands slot each row calls. Focus and Interact are the editor's own (Interact is #487's store). */
const SLOT: Partial<Record<FrameMenuItemId, keyof FrameCommands>> = {
  openInChrome: "openInChrome",
  copyUrl: "copyUrl",
  compareWithMain: "compareWithMain",
  duplicateAsDraft: "duplicateAsDraft",
  reload: "reload",
  fillSample: "fillSampleData",
  slowData: "setDataSlow",
  makeRealOnto: "makeReal",
  makeReal: "makeReal",
  makeRealPage: "makeReal",
  lockFromAgents: "lockFromAgents",
  remove: "remove",
  throwAwaySet: "throwAwaySet",
};

export interface MenuContext {
  simple: boolean;
  /** "I ship code": git words show (Compare with main). */
  ship?: boolean;
  /** The frame is an explore draft (facts kind `explore`). */
  explore: boolean;
  /** FR-19: an explore draft proper (facts kind `explore`, not a proposal): Make it real offers Drafts or a page. */
  exploreDraft?: boolean;
  /** SR-6: a new screen (facts kind `draft`, not a take): Make it real makes it a page with its own route. */
  draft?: boolean;
  /** The frame has a live page to copy, open or reload (a draft frame has none). */
  live: boolean;
  /** The host can save a picture of a page (the Save a picture row shows). */
  picture?: boolean;
  /** The person can comment and the host keeps comments (the Comment row shows). */
  comment?: boolean;
  /** OV-11: the frame's root is locked from agents, so the row reads "Unlock from agents". */
  locked?: boolean;
  /** DA-7: Slow data is on for the frame, so the row reads "Normal speed". */
  slow?: boolean;
  /** DX-6: the explore set the frame is in, when it has more than one draft: "Throw away the set" shows. */
  exploreSet?: { name: string; size: number };
  /** SR-8: the screen an explore draft was made beside: "Replace <name>" leads its Make it real rows. */
  origin?: ExploreOrigin;
  /** FR-10: the frame is a pinned state, so taking it off the canvas deletes it. */
  pinned?: boolean;
  /** What Delete takes when the frame is a page of the app, a step of a prototype, or a version waiting for a pick. */
  deletes?: "page" | "prototype" | "version";
  /** #1412: the size chip's words ("Desktop · 1280") while the header has no room for the chip: a Size row leads. */
  size?: string;
  /** #1412: the theme chip's word ("Light") while the header has no room for it and the app has a dark mode. */
  theme?: string;
}

interface Row {
  id: FrameMenuItemId;
  label: string;
  simpleLabel?: string;
  keys?: string;
  sep?: boolean;
  danger?: boolean;
  /** Not in Simple. */
  pro?: boolean;
  /** Needs a live page. */
  page?: boolean;
}

const ROWS: readonly Row[] = [
  { id: "focus", label: "Focus", keys: "F" },
  { id: "openInChrome", label: "Check in Chrome", sep: true, page: true },
  { id: "shareLink", label: "Share link…" },
  { id: "copyUrl", label: "Copy URL", pro: true, page: true },
  { id: "picture", label: "Save a picture", page: true },
  { id: "compareWithMain", label: "Compare with main", pro: true, page: true },
  // Comments are made from the object: this opens the new-comment box on the frame.
  { id: "comment", label: "Comment" },
  // Decisions > Sample data: a frame with no data gets synthetic fixtures with the app's own shapes, labelled Sample.
  { id: "fillSample", label: "Fill with sample data", page: true },
  // DA-7: every request the frame makes takes 1.5 s longer, to see loading states with real data.
  { id: "slowData", label: "Slow data", page: true, pro: true },
  { id: "duplicateAsDraft", label: "Duplicate as draft", sep: true },
  // SR-8: an explore draft made beside a screen goes back onto it by default; the label names the screen.
  { id: "makeRealOnto", label: "Replace" },
  { id: "makeReal", label: "Make it real" },
  { id: "makeRealPage", label: "Make it real on a page" },
  // ⌘R reloads the selected frame only (`isReloadKey`, FrameMenu.tsx); with no frame selected it stays the browser's.
  { id: "reload", label: "Reload", keys: "⌘R", page: true },
  // OV-11 on the frame's root element (overlay/frame-lock.ts): it needs the page's elements, so a live page.
  { id: "lockFromAgents", label: "Lock from agents", keys: "L", sep: true, page: true },
  // Out of view only; Delete, below it, takes the thing itself.
  { id: "remove", label: "Remove from canvas" },
  { id: "deletePage", label: "Delete page", sep: true, danger: true },
  { id: "deletePrototype", label: "Delete prototype", sep: true, danger: true },
  { id: "deleteVersion", label: "Delete version", sep: true, danger: true },
  // DX-6: an explore draft is free to throw away, alone (the row above reads "Throw away") or with its whole set.
  { id: "throwAwaySet", label: "Throw away the set", danger: true },
];

/** The rows of a frame's menu, in order, with what is live. */
export function frameMenuItems(commands: FrameCommands, ctx: MenuContext): FrameMenuItem[] {
  const out: FrameMenuItem[] = [];
  // The chips the header had no room for (#1412). They open their own menus, which say when a pick isn't live yet.
  if (ctx.size !== undefined) out.push({ id: "size", label: "Size", hint: ctx.size, submenu: true, disabled: false });
  if (ctx.theme !== undefined) out.push({ id: "theme", label: "Theme", hint: ctx.theme, submenu: true, disabled: false });
  const lead = out.length > 0;
  for (const r of ROWS) {
    if (r.pro && ctx.simple) continue;
    if (r.id === "comment" && !ctx.comment) continue;
    if (r.id === "picture" && !ctx.picture) continue;
    if (r.id === "makeReal" && !ctx.explore && !ctx.draft) continue;
    if (r.id === "makeRealPage" && !ctx.exploreDraft) continue;
    if (r.id === "makeRealOnto" && !(ctx.exploreDraft && ctx.origin)) continue;
    if (r.id === "throwAwaySet" && !(ctx.exploreDraft && ctx.exploreSet && ctx.exploreSet.size > 1)) continue;
    const deletes = r.id.startsWith("delete");
    if (deletes && r.id.slice("delete".length).toLowerCase() !== ctx.deletes) continue;
    if (r.id === "remove" && ctx.deletes === "version") continue;
    let live: boolean;
    // Focus and Share link are the editor's own: Share link opens the Share popover (FR-17, SH-16) on this frame.
    if (r.id === "focus" || r.id === "shareLink" || r.id === "comment" || deletes) live = true;
    else if (r.id === "picture") live = ctx.live;
    else if (r.id === "makeRealOnto") live = !!commands.makeReal && !!ctx.origin?.page;
    else if (!SLOT[r.id]) live = false;
    else live = !!commands[SLOT[r.id]!] && (!r.page || ctx.live);
    const label =
      ctx.simple && r.simpleLabel
        ? r.simpleLabel
        : r.id === "compareWithMain" && !ctx.ship
          ? "Compare with the original"
          : r.id === "slowData" && ctx.slow
            ? "Normal data speed"
            : r.id === "lockFromAgents" && ctx.locked
              ? "Unlock from agents"
              : r.id === "makeRealOnto" && ctx.origin
                ? `Replace ${ctx.origin.name}`
                : r.id === "makeRealPage" && ctx.origin
                  ? "Make it a new screen"
                  : r.id === "makeReal" && ctx.exploreDraft
                    ? "Make it real in Drafts"
                    : r.id === "remove" && ctx.exploreDraft
                      ? "Throw away"
                      : r.id === "remove" && ctx.pinned
                        ? "Delete pinned state"
                        : r.id === "remove" && ctx.deletes === "prototype"
                          ? "Remove this step"
                          : r.id === "throwAwaySet" && ctx.exploreSet
                            ? `Throw away the set (${ctx.exploreSet.size})`
                            : r.label;
    out.push({
      id: r.id,
      label,
      ...(r.keys ? { keys: r.keys } : {}),
      disabled: !live,
      ...(live
        ? {}
        : {
            title:
              r.id === "makeRealOnto" && ctx.origin && !ctx.origin.page
                ? (ctx.origin.why ?? `${ctx.origin.name} has no page of its own to replace`)
                : r.page && !ctx.live && (r.id === "picture" || commands[SLOT[r.id]!])
                  ? "This frame has no page yet"
                  : COMING_SOON,
          }),
      ...(r.sep || (lead && r.id === "focus") ? { sep: true } : {}),
      ...(r.danger || (r.id === "remove" && (ctx.exploreDraft || ctx.pinned)) ? { danger: true } : {}),
    });
  }
  return out;
}

/** ⌘R (Ctrl+R off the Mac), no ⇧ or ⌥, not repeating: the frame menu's Reload for the selected frame. */
export function isReloadKey(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat">): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.repeat && (e.code === "KeyR" || e.key === "r" || e.key === "R");
}

/** The ⋯ chip's accessible name. */
export const FRAME_MENU_LABEL = "Frame menu";
