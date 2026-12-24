/**
 * The size and theme chips' rules (FR-5, FR-6; master doc › E04 Frames, anatomy callouts 3 and 4 and the "Every part,
 * specified" rows), pure so they test without a DOM.
 *
 * FR-5: the chip reads "md · 1280" (the breakpoint the width is in, then the width), or a device name for a preset
 * ("Tablet"). Its menu lists the app's breakpoints (read from Tailwind or its CSS, `app.viewports`), then Phone 390,
 * Tablet 834, Desktop 1440 and Custom. A breakpoint with no name is labelled by its width. Simple: Phone, Tablet and
 * Desktop only.
 *
 * FR-6: the theme chip is a sun or moon and the word, with Light, Dark and System; it shows only when the app has a
 * dark mode. The frame's theme is the app's, never inspa's own (SY-4).
 */
import type { Frame } from "../doc.js";
import type { AppViewports, FrameTheme } from "./facts.js";
import { PAGE_GAP_X, PAGE_GAP_Y } from "../flow/routes.js";
import { snapStops, stopNaming } from "./header.js";

/** A device preset's height: Phone 390 × 844, Tablet 834 × 1112, Desktop 1440 × 900. Any other name keeps the frame's height. */
const PRESET_HEIGHTS: Readonly<Record<string, number>> = { Phone: 844, Tablet: 1112, Desktop: 900 };

/** "1440 × 900": width and height with the × sign (never an x). */
export const sizeText = (w: number, h: number): string => `${w} × ${h}`;

export interface SizeRow {
  id: string;
  /** "sm", "Phone", or the width for a breakpoint with no name. */
  label: string;
  /** "1440 × 900" in mono on the right. */
  hint: string | null;
  width: number;
  /** What the frame is resized to: a preset's own height, else the frame's. */
  height: number;
  group: "breakpoints" | "presets";
}

type Box = Pick<Frame, "id" | "x" | "y" | "w" | "h" | "draft">;
/** Each page's size when it was last on desktop. */
const onDesktop = new Map<string, { w: number; h: number }>();
/** Sizes typed by hand, which Desktop never goes back to. */
const typedSizes = new Map<string, string>();
export const noteTyped = (id: string, w: number, h: number) => void typedSizes.set(id, sizeText(w, h));
/** The room a page's header needs above the page. */
const HEADER_ROOM = 60;

/** How a page is sized on this canvas: Desktop is what it was, or what the other pages are, and nothing runs into the page below. */
export function canvasSizes(page: Box, frames: readonly Box[]): { desktop: { w: number; h: number } | null; maxHeight: number } {
  const size = (f: Box) => ({ w: f.w, h: f.h });
  if (deviceName(page.w) === "Desktop" && typedSizes.get(page.id) !== sizeText(page.w, page.h)) onDesktop.set(page.id, size(page));
  const others = frames.filter((f) => f.id !== page.id && !f.draft && deviceName(f.w) === "Desktop");
  const count = (f: Box) => others.filter((o) => o.w === f.w && o.h === f.h).length;
  const usual = others.reduce<Box | null>((best, f) => (best && count(best) >= count(f) ? best : f), null);
  const below = frames
    .filter((f) => f.id !== page.id && f.y >= page.y + page.h && f.x < page.x + page.w && f.x + f.w > page.x)
    .map((f) => f.y - HEADER_ROOM - page.y);
  return { desktop: onDesktop.get(page.id) ?? (usual && size(usual)), maxHeight: Math.max(page.h, Math.min(Infinity, ...below)) };
}

/** Where the pages right of and below `page` go so that it can be `w` × `h` without covering them. */
export function makeRoom(page: Box, w: number, h: number, frames: readonly Box[]): { id: string; x: number; y: number }[] {
  const right = page.x + page.w;
  const bottom = page.y + page.h;
  const beside = frames.filter((f) => f.id !== page.id && f.x >= right && f.y < page.y + Math.max(h, page.h) && f.y + f.h > page.y);
  const under = frames.filter((f) => f.id !== page.id && f.y >= bottom && !beside.includes(f));
  const nearX = Math.min(...beside.map((f) => f.x));
  const nearY = Math.min(...under.filter((f) => f.x < page.x + Math.max(w, page.w) && f.x + f.w > page.x).map((f) => f.y));
  const dx = beside.length ? page.x + w + Math.min(nearX - right, PAGE_GAP_X) - nearX : 0;
  const dy = Number.isFinite(nearY) ? page.y + h + Math.min(nearY - bottom, PAGE_GAP_Y) - nearY : 0;
  return [...(dx > 0 ? beside.map((f) => ({ id: f.id, x: f.x + dx, y: f.y })) : []), ...(dy > 0 ? under.map((f) => ({ id: f.id, x: f.x, y: f.y + dy })) : [])];
}

/** The size menu's rows: the app's breakpoints (Pro only), then the presets. Custom is drawn after them. */
export function sizeRows(v: AppViewports, simple: boolean, frameHeight = 800, on?: ReturnType<typeof canvasSizes>): SizeRow[] {
  const rows: SizeRow[] = [];
  if (!simple) {
    for (const b of [...v.breakpoints].sort((a, c) => a.width - c.width)) {
      rows.push({
        id: `bp:${b.name ?? b.width}`,
        label: b.name ?? String(b.width),
        hint: sizeText(b.width, frameHeight),
        width: b.width,
        height: frameHeight,
        group: "breakpoints",
      });
    }
  }
  for (const p of v.presets) {
    const own = p.name === "Desktop" ? on?.desktop : null;
    const width = own?.w ?? p.width;
    const height = Math.min(own?.h ?? PRESET_HEIGHTS[p.name] ?? frameHeight, on?.maxHeight ?? Infinity);
    rows.push({ id: `preset:${p.name}`, label: p.name, hint: sizeText(width, height), width, height, group: "presets" });
  }
  return rows;
}

/** The device name Simple uses for any width. */
export const deviceName = (w: number) => (w < 600 ? "Phone" : w < 1100 ? "Tablet" : "Desktop");

/**
 * The size chip's words for a frame `width` px wide: a preset's name at exactly its width ("Tablet"), else the
 * breakpoint the width is in and the width ("md · 1280"), else the width alone. Simple: the device name only.
 */
export function sizeLabel(width: number, v: AppViewports, simple: boolean): string {
  if (simple) return deviceName(width);
  const preset = v.presets.find((p) => p.width === width);
  if (preset) return preset.name;
  const at = stopNaming(
    width,
    snapStops(v, false).filter((s) => !s.preset),
  );
  return at?.name ? `${at.name} · ${width}` : String(width);
}

/**
 * The size chip's words (V3-02 › Header chips, AU-4 #1193): the device name and the width, "Desktop · 1280", never
 * "1280 × 800" or a breakpoint code; the menu still lists the app's breakpoints by name. Simple: the device name only.
 */
export function sizeChipText(width: number, simple: boolean): { name: string; width: string | null } {
  return { name: deviceName(width), width: simple ? null : String(width) };
}

/** The size chip as one line: "Desktop · 1280" (Simple: "Desktop"). */
export function sizeChipLine(width: number, simple: boolean): string {
  const t = sizeChipText(width, simple);
  return t.width ? `${t.name} · ${t.width}` : t.name;
}

/**
 * The widths Spread sizes fans a frame out to (FR-7: "sizes (every breakpoint)"): each breakpoint the menu lists,
 * narrowest first; with none (an app without breakpoints, or Simple), the device presets. Each width once.
 */
export function spreadSizeWidths(rows: readonly SizeRow[]): number[] {
  const bps = rows.filter((r) => r.group === "breakpoints");
  return [...new Set((bps.length ? bps : rows.filter((r) => r.group === "presets")).map((r) => r.width))].sort((a, b) => a - b);
}

/** The row a frame of `width` is on now, to mark it in the menu. */
export function currentRow(rows: readonly SizeRow[], width: number): string | null {
  return rows.find((r) => r.width === width)?.id ?? null;
}

/** The narrowest and widest a Custom width may be, in CSS px. */
export const CUSTOM_MIN = 240;
export const CUSTOM_MAX = 3840;

/** A typed side of the open page, held to the range; null when it isn't a number. */
export function parseSide(text: string): number | null {
  const m = /^\s*(\d+)\s*(px)?\s*$/i.exec(text);
  return m && Math.min(CUSTOM_MAX, Math.max(CUSTOM_MIN, Number(m[1])));
}

/** A typed Custom width, or null when it isn't a whole number of px in range. */
export function parseCustomWidth(text: string): number | null {
  const m = /^\s*(\d{2,4})\s*(px)?\s*$/i.exec(text);
  if (!m) return null;
  const w = Number(m[1]);
  return w >= CUSTOM_MIN && w <= CUSTOM_MAX ? w : null;
}

// ---- FR-6 ----

export const THEMES: readonly { id: FrameTheme; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "system", label: "System" },
];

export const themeLabel = (t: FrameTheme) => THEMES.find((x) => x.id === t)?.label ?? "System";

/** Whether the theme chip shows: only when the app has a dark mode. */
export const hasThemeChip = (v: AppViewports) => v.darkMode.has === true;

/** What the host sends the frame's overlay (`inspa:force-theme`): a theme name, or null for the system's. */
export const forcedTheme = (t: FrameTheme): string | null => (t === "system" ? null : t);
