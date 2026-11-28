/**
 * Scope chip (#237, master doc › C04 Inspect, Designer panel P1-5): one chip in the Design head that says
 * which breakpoint and theme an edit on the selection is made at, e.g. "md · dark", or "All sizes · all themes".
 * Pure, so it's unit-tested; `ScopeChip.tsx` draws it.
 */
import { mediaQuery, scopeLabel, type ScopeBreakpoint, type SizeScope } from "./breakpointScope.js";

/** The breakpoint the chip names: the `max-width` the edit uses and, when the app names it, its name ("md"). */
export interface ChipBreakpoint {
  width: number;
  name?: string | null;
}

/** A breakpoint token's name: `--breakpoint-md` → "md", `--bp-tablet` → "tablet", `--screen-lg` → "lg". */
const BP_TOKEN = /^--(?:breakpoints?|bps?|screens?)[-_](.+)$/i;
const PX = /^\s*(\d+(?:\.\d+)?)(px|em|rem)\s*$/i;

/** A CSS length in px (`em`/`rem` × 16, as the server reads breakpoints), or null. */
function lengthPx(value: string): number | null {
  const m = PX.exec(value);
  if (!m) return null;
  const n = Number(m[1]);
  return Math.round(m[2]!.toLowerCase() === "px" ? n : n * 16);
}

/**
 * The app's name for the breakpoint "this size and below" uses: the suffix of a breakpoint token
 * (`--breakpoint-md: 768px` → "md") whose value is the declared breakpoint's width. Null when the
 * breakpoint is the canvas width (the app declares none that fits) or no token names that width.
 */
export function breakpointName(bp: ScopeBreakpoint | null | undefined, tokens: readonly { name: string; value: string }[]): string | null {
  const width = bp?.from?.width;
  if (width === undefined) return null;
  for (const t of tokens) {
    const name = BP_TOKEN.exec(t.name)?.[1];
    if (name && lengthPx(t.value) === width) return name;
  }
  return null;
}

/** Simple's plain words for a width: Phone, Tablet or Desktop size (no px, no media query). */
export function plainSize(width: number): string {
  if (width <= 600) return "Phone size";
  if (width < 1280) return "Tablet size";
  return "Desktop size";
}

/**
 * The chip's words: the breakpoint ("md", else "≤ 768px"; "All sizes" when the edit applies at every
 * width or there is no breakpoint to scope to), then the forced theme ("all themes" when none is forced).
 * Simple says the size in plain words ("Phone size · dark").
 */
export function scopeChipLabel(scope: SizeScope, breakpoint: ChipBreakpoint | null | undefined, theme: string | null | undefined, o: { simple?: boolean } = {}): string {
  const size =
    scope === "below" && breakpoint ? (o.simple ? plainSize(breakpoint.width) : breakpoint.name || scopeLabel(breakpoint.width)) : "All sizes";
  return `${size} · ${theme || "all themes"}`;
}

/**
 * The chip's tooltip: where the change goes, in full. The theme is what the canvas shows and the Inspector
 * reads values in; the element's styles themselves are written once for every theme.
 */
export function scopeChipTitle(scope: SizeScope, breakpoint: ChipBreakpoint | null | undefined, theme: string | null | undefined, o: { simple?: boolean } = {}): string {
  const where =
    scope === "below" && breakpoint
      ? o.simple
        ? `Changes apply at this size (${breakpoint.width}px wide) and below`
        : `Changes go into @media ${mediaQuery(breakpoint.width)}${breakpoint.name ? `, the app's ${breakpoint.name} breakpoint` : ""}`
      : "Changes apply at every size";
  const seen = theme ? `, seen in the ${theme} theme (tokens keep their value in each theme)` : ", in every theme";
  return `${where}${seen}.${breakpoint ? " Click to change it under Apply at." : ""}`;
}
