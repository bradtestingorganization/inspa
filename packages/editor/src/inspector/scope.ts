/**
 * The scope chip (master doc › E09 Inspector, IN-3; Designer panel P1-5): the size and theme an edit writes to,
 * "md · light". Pure, so it is unit tested without a DOM.
 *
 * - The size is the app breakpoint that holds the frame's viewport width: the widest breakpoint at or under it
 *   (min-width, mobile first, as Tailwind reads `md:`), or `base` under the narrowest.
 * - The breakpoints are the screens the project's Tailwind has, by their own names (`/api/app/viewports`), else the
 *   widths its CSS declares (`/api/breakpoints`), named as Tailwind names them when the width is one of Tailwind's (768 is md), else by the width itself ("900"). A
 *   project that declares none gets Tailwind's default screens (sm 640, md 768, lg 1024, xl 1280, 2xl 1536): the
 *   same names a Tailwind project's `md:` means without a config, so the chip never says nothing.
 * - The theme is the frame's theme (FR-6, #489): light unless the frame is shown dark.
 * - The menu (IN-3): All sizes, md and up, md only; Light only, Light and dark, each with the prefix it writes
 *   (`md:`, `md:max-lg:`, `dark:`), or in a project without Tailwind the media query's width.
 * - The default follows the frame being edited: its size and up, its theme only. The chip only records a choice (the
 *   inspector store); the writes are the next ticket's.
 */
import type { AppBreakpoint } from "../frames/facts.js";
import { deviceName } from "../frames/sizes.js";

export interface Breakpoint {
  name: string;
  /** Its min-width, in CSS px. */
  width: number;
  /** The project's own Tailwind screen: its name is a variant (`tablet:`). */
  screen?: true;
}

/** Tailwind's default screens: the names a breakpoint width gets, and the scale for a project that declares none. */
export const TAILWIND_SCREENS: readonly Breakpoint[] = Object.freeze([
  { name: "sm", width: 640 },
  { name: "md", width: 768 },
  { name: "lg", width: 1024 },
  { name: "xl", width: 1280 },
  { name: "2xl", width: 1536 },
]);

/** The size under the narrowest breakpoint (unprefixed in Tailwind). */
export const BASE = "base";

/**
 * The project's breakpoints, narrowest first: the screens its Tailwind has (`app`, by their own names), else the widths its
 * CSS declares, one per width, else Tailwind's.
 */
export function namedBreakpoints(widths: readonly number[] | null | undefined, app: readonly AppBreakpoint[] = []): Breakpoint[] {
  const screens = app.flatMap((b) => (b.name && b.width > 0 && /^tailwind-/.test(b.source) ? [{ name: b.name, width: b.width, screen: true as const }] : []));
  if (screens.length) return screens.sort((x, y) => x.width - y.width);
  const ws = [...new Set((widths ?? []).filter((w) => Number.isFinite(w) && w > 0).map((w) => Math.round(w)))].sort((a, b) => a - b);
  if (!ws.length) return [...TAILWIND_SCREENS];
  return ws.map((width) => ({ name: TAILWIND_SCREENS.find((s) => s.width === width)?.name ?? String(width), width }));
}

export interface SizeAt {
  /** The breakpoint's name, or `base` under the narrowest. */
  name: string;
  /** Its min-width (0 for base). */
  width: number;
  screen?: true;
  /** The next breakpoint up, which bounds "md only"; null for the widest. */
  next: Breakpoint | null;
}

/** The breakpoint that holds a `width`-wide viewport. */
export function sizeAt(width: number, breakpoints: readonly Breakpoint[]): SizeAt {
  const bps = [...breakpoints].sort((a, b) => a.width - b.width);
  let at: Breakpoint | null = null;
  for (const b of bps) if (b.width <= width) at = b;
  const next = bps.find((b) => b.width > (at?.width ?? width)) ?? null;
  return at ? { ...at, next } : { name: BASE, width: 0, next };
}

export type Theme = "light" | "dark";

/** Write to every size, this size and up, or this size only. */
export type SizeScope = "all" | "up" | "only";
/** Write to this theme only, or to light and dark. */
export type ThemeScope = "only" | "both";

export interface Scope {
  size: SizeScope;
  theme: ThemeScope;
}

/** The default: what the frame being edited shows, its size and up and its theme only. Under every breakpoint, all sizes. */
export function defaultScope(size: SizeAt): Scope {
  return { size: size.name === BASE ? "all" : "up", theme: "only" };
}

export interface ScopeOption<T> {
  id: T;
  label: string;
  /** What it writes: the Tailwind prefix (empty for none), or the media query's width without Tailwind. */
  prefix: string;
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** Whether Tailwind knows `name` as a screen without a config (`md:`); a width named by its number ("900") isn't one. */
const isScreen = (name: string) => TAILWIND_SCREENS.some((s) => s.name === name);

/**
 * The Tailwind variants for a breakpoint: `md` and `max-md` for a screen, the arbitrary `min-[900px]` and `max-[900px]`
 * for a width Tailwind has no name for (a bare `900:` is no variant at all, so the class would do nothing). Tailwind's
 * `max-[900px]` is below 900, as `max-md` is below md.
 */
const minVariant = (b: Breakpoint) => (b.screen || isScreen(b.name) ? b.name : `min-[${b.width}px]`);
const maxVariant = (b: Breakpoint) => (b.screen || isScreen(b.name) ? `max-${b.name}` : `max-[${b.width}px]`);

/**
 * The size rows of the menu, for the frame's size. Under every breakpoint "and up" is All sizes, so it is left out;
 * at the widest breakpoint "only" is "and up", so that is left out.
 */
export function sizeOptions(size: SizeAt, tailwind = true): ScopeOption<SizeScope>[] {
  const out: ScopeOption<SizeScope>[] = [{ id: "all", label: "All sizes", prefix: "" }];
  if (size.name !== BASE) out.push({ id: "up", label: `${size.name} and up`, prefix: tailwind ? `${minVariant(size)}:` : `min-width: ${size.width}px` });
  if (size.next) {
    const base = size.name === BASE;
    const below = size.next.width - 1;
    const prefix = tailwind ? `${base ? "" : `${minVariant(size)}:`}${maxVariant(size.next)}:` : base ? `max-width: ${below}px` : `${size.width} to ${below}px`;
    out.push({ id: "only", label: `${size.name} only`, prefix });
  }
  return out;
}

/** "Phone only" when the size is that device, else its width in words. Null on a desktop, or with nothing wider: every size it is. */
export function deviceOnly(width: number, size: SizeAt): string | null {
  const device = deviceName(width);
  if (device === "Desktop" || !size.next) return null;
  const fits = device === "Phone" ? size.next.width <= 768 : size.width >= 600 && size.next.width <= 1280;
  return fits ? `${device} only` : size.width ? `${size.width} to ${size.next.width - 1} wide` : `Under ${size.next.width} wide`;
}

/** The theme rows: this theme only, or light and dark (which writes the other theme's variant too). */
export function themeOptions(theme: Theme, tailwind = true): ScopeOption<ThemeScope>[] {
  const dark = tailwind ? "dark:" : "dark";
  return [
    { id: "only", label: `${cap(theme)} only`, prefix: theme === "dark" ? dark : "" },
    { id: "both", label: "Light and dark", prefix: theme === "dark" ? "" : dark },
  ];
}

/** A choice the frame's size can't take (an "md only" kept from a frame at the widest size) reads as its default. */
export function validScope(scope: Scope, size: SizeAt, tailwind = true): Scope {
  const ids = sizeOptions(size, tailwind).map((o) => o.id);
  return ids.includes(scope.size) ? scope : { ...scope, size: defaultScope(size).size };
}

/** The chip's words: "md · light", "all sizes · light", "md only · light + dark". */
export function scopeText(size: SizeAt, theme: Theme, scope: Scope): string {
  const s = scope.size === "all" ? "all sizes" : scope.size === "only" ? `${size.name} only` : size.name;
  const t = scope.theme === "both" ? "light + dark" : theme;
  return `${s} · ${t}`;
}

/** Whether the project writes Tailwind classes (the session's Styling fact says so). */
export function isTailwind(styling: string | null | undefined): boolean {
  return !styling || /tailwind/i.test(styling);
}
