/**
 * Window sizes and the safe area (master doc › Canvas screens › V3-12 Dark, sizes and density › Window sizes, Anatomy).
 *
 * The editor gives space back in a fixed order instead of squeezing both side panels: 1440 and up is xl (everything as
 * drawn), 1280 to 1439 is lg (inspector 280), 1024 to 1279 is md (one side panel at a time, Share and the zoom in the
 * right island's ⋯). Under 760 px tall the window is short. The canvas never goes under 600 px wide.
 *
 * The safe area is the rect the camera respects: left = the side island's right edge + 16, right = the inspector's left
 * edge − 16, top 64, bottom = the composer card's top − 16. (V3-06's own safe area, panels/geometry.ts `safeArea`, is
 * its x span with no 16 px on the left; the camera's pan still reads that one until the camera re-aim lands.)
 *
 * Pure: the window's size and what the person has open in, the layout out. windowSize.ts writes it on the root.
 */
import { INSPECTOR_GAP, panelRight, RAIL_LEFT, RAIL_TOP, RAIL_WIDTH } from "../panels/geometry.js";
import { PANEL_WIDTH } from "../panels/store.js";
import { INSPECTOR_WIDTH } from "../inspector/store.js";

export type SizeClass = "xl" | "lg" | "md";

/** The widths where the size class changes (V3-12 › Window sizes). */
export const XL_FROM = 1440;
export const LG_FROM = 1280;
/** Under this many px tall the window is short: inspector sections fold to their headers, stacks cap. */
export const SHORT_UNDER = 760;
/** The canvas is never narrower than this (V3-12 › Fold order). */
export const MIN_CANVAS = 600;
/** The gap the safe area keeps from the side island and the inspector. */
export const SAFE_GAP = INSPECTOR_GAP;
/** The inspector's width below xl. */
export const INSPECTOR_NARROW = 280;
/** Room the composer card takes at the bottom when its top isn't known (its 12 px margin and the card). */
export const COMPOSER_ROOM = 88;

export function sizeClass(width: number): SizeClass {
  return width >= XL_FROM ? "xl" : width >= LG_FROM ? "lg" : "md";
}

export function isShort(height: number): boolean {
  return height < SHORT_UNDER;
}

export interface Widths {
  /** The inspector's width at this size (xl: the person's, 296 by default). */
  inspector: number;
  /** Share and the zoom sit in the right island's ⋯ menu. */
  shareInMenu: boolean;
}

export function widthsFor(size: SizeClass): Widths {
  return size === "xl" ? { inspector: INSPECTOR_WIDTH, shareInMenu: false } : { inspector: INSPECTOR_NARROW, shareInMenu: size === "md" };
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/** The safe area for a window with the rail panel `panel` px wide (null: closed) and the inspector `inspector` px. */
export function safeArea(win: { width: number; height: number }, open: { panel: number | null; inspector: number | null; composerTop?: number }): Rect {
  const left = (open.panel == null ? RAIL_LEFT + RAIL_WIDTH : panelRight(open.panel)) + SAFE_GAP;
  const right = win.width - RAIL_LEFT - (open.inspector ?? 0) - SAFE_GAP;
  const top = RAIL_TOP;
  const bottom = (open.composerTop ?? win.height - COMPOSER_ROOM) - SAFE_GAP;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

export interface Layout {
  size: SizeClass;
  short: boolean;
  /** The rail panel shows. */
  panel: boolean;
  /** The inspector shows. */
  inspector: boolean;
  /** Which side panel the fold order put away, if any. */
  folded: "panel" | "inspector" | null;
  safe: Rect;
}

/**
 * What the window shows when the person has `want` open (`last`: the one they opened last), the fold order applied:
 * md shows one side panel, the last opened; lg and xl keep both unless the canvas would go under 600 px, when the rail
 * panel folds (fold order step 1).
 */
export function layoutFor(
  win: { width: number; height: number },
  want: { panel: boolean; inspector: boolean; last?: "panel" | "inspector"; panelWidth?: number; inspectorWidth?: number; composerTop?: number },
): Layout {
  const size = sizeClass(win.width);
  const panelW = want.panelWidth ?? PANEL_WIDTH;
  const inspW = want.inspectorWidth ?? widthsFor(size).inspector;
  let panel = want.panel;
  let inspector = want.inspector;
  let folded: Layout["folded"] = null;
  if (panel && inspector) {
    const both = safeArea(win, { panel: panelW, inspector: inspW, composerTop: want.composerTop });
    if (size === "md" || both.width < MIN_CANVAS) {
      if (size === "md" && want.last === "panel") {
        inspector = false;
        folded = "inspector";
      } else {
        panel = false;
        folded = "panel";
      }
    }
  }
  const safe = safeArea(win, { panel: panel ? panelW : null, inspector: inspector ? inspW : null, composerTop: want.composerTop });
  return { size, short: isShort(win.height), panel, inspector, folded, safe };
}
