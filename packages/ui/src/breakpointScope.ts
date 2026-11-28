/**
 * Breakpoint-scoped edits (#395): when the canvas is narrower than desktop, the
 * Inspector can apply its changes "at this size and below" as a real
 * `@media (max-width: …)` rule in the element's own stylesheet, at a breakpoint
 * the app already declares. Pure, so it's unit-tested; the server finds the
 * declared breakpoints and the element's rule (`GET /api/breakpoints`).
 */
import type { StyleChange } from "./protocol.js";
import { VIEWPORTS, viewportPreset, type Breakpoint, type ViewportId } from "./viewport.js";

/** One breakpoint width the project's CSS declares (from `GET /api/breakpoints`). */
export interface DeclaredBreakpoint {
  width: number;
  query: "max-width" | "min-width" | "token";
  file: string;
}

/** The stylesheet rule that styles the selected element. */
export interface ScopeRule {
  selector: string;
  file: string;
}

export interface ScopeInfo {
  breakpoints: DeclaredBreakpoint[];
  rule: ScopeRule | null;
}

/** All sizes (the default) or this size and below. */
export type SizeScope = "all" | "below";

/** The desktop preset's width: a canvas narrower than this offers the scope toggle. */
export const DESKTOP_WIDTH = VIEWPORTS.find((v) => v.id === "desktop")?.width ?? 1280;

const QUERIES = new Set(["max-width", "min-width", "token"]);

/** `GET /api/breakpoints`'s answer, keeping only well-formed entries. */
export function parseScopeInfo(v: unknown): ScopeInfo {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const breakpoints = (Array.isArray(o.breakpoints) ? o.breakpoints : [])
    .filter(
      (b): b is DeclaredBreakpoint =>
        !!b &&
        typeof (b as DeclaredBreakpoint).width === "number" &&
        Number.isFinite((b as DeclaredBreakpoint).width) &&
        (b as DeclaredBreakpoint).width > 0 &&
        QUERIES.has((b as DeclaredBreakpoint).query) &&
        typeof (b as DeclaredBreakpoint).file === "string",
    )
    .map(({ width, query, file }) => ({ width, query, file }));
  const r = o.rule as Record<string, unknown> | null | undefined;
  const rule = r && typeof r.selector === "string" && typeof r.file === "string" ? { selector: r.selector, file: r.file } : null;
  return { breakpoints, rule };
}

/**
 * The width the selection is seen at: the active side-by-side breakpoint frame's (#263)
 * when that mode is on, else the viewport preset's. Null for Fit (no fixed width).
 */
export function canvasWidth(o: { bpOn: boolean; breakpoints: readonly Breakpoint[]; active: number; viewport: ViewportId }): number | null {
  if (o.bpOn) return o.breakpoints[o.active]?.width ?? o.breakpoints[0]?.width ?? null;
  return viewportPreset(o.viewport)?.width ?? null;
}

/** True when the canvas is narrower than desktop, so the scope toggle shows. */
export function isNarrow(width: number | null | undefined): width is number {
  return typeof width === "number" && width > 0 && width < DESKTOP_WIDTH;
}

export interface ScopeBreakpoint {
  /** The `max-width` the edit uses. */
  width: number;
  /** The declared breakpoint it comes from; absent when the repo declares none that fits (the viewport width is used). */
  from?: DeclaredBreakpoint;
}

/**
 * The breakpoint for "this size and below" at `width`: the nearest one the repo declares
 * that still covers this width (the smallest `max-width` ≥ width; a `min-width: W` counts
 * as `max-width: W-1`, its "below"), else the width itself.
 */
export function chooseBreakpoint(width: number, declared: readonly DeclaredBreakpoint[]): ScopeBreakpoint {
  const w = Math.round(width);
  let best: ScopeBreakpoint | null = null;
  for (const b of declared) {
    const max = b.query === "min-width" ? b.width - 1 : b.width;
    if (max < w) continue;
    if (!best || max < best.width) best = { width: max, from: b };
  }
  return best ?? { width: w };
}

/** `(max-width: 640px)`. */
export function mediaQuery(width: number): string {
  return `(max-width: ${width}px)`;
}

/** `≤ 640px`. */
export function scopeLabel(width: number): string {
  return `≤ ${width}px`;
}

/**
 * The History name of a scoped step: `padding → --space-2 at ≤ 640px` (tokens by name,
 * other values as typed; state changes are not scoped, so they're left out).
 */
export function scopeLead(changes: readonly StyleChange[], width: number): string {
  const items = changes.filter((c) => !c.state).map((c) => `${c.prop} → ${c.token ?? c.value}`);
  return `${items.length ? items.join(", ") : "Styles"} at ${scopeLabel(width)}`;
}

/** A resting style line of a design prompt: `- padding: var(--space-2) (token --space-2)`. */
const RESTING = /^- [a-z][a-z-]*: /;
/** A block head: `<header> at src/layout/PageHeader.tsx:12:`. */
const HEAD = /^<[^>\s]+> at \S+?:\d+(?::\d+)?(?: \(.*\))?:$/;

/**
 * Scope a design prompt (`designPrompt`) to this size and below: the History name first,
 * every resting style line as `- @media (max-width: Npx) prop: value…`, then a
 * `- @media (…) rule: <selector> in <file>` line at the end of each block (or a note that
 * no rule was found), and a paragraph telling the agent what the lines mean. The FakeAgent
 * reads the `@media` lines (packages/core/README.md), so keep that shape.
 */
export function scopePrompt(prompt: string, o: { width: number; rule: ScopeRule | null; changes: readonly StyleChange[] }): string {
  const q = mediaQuery(o.width);
  const ruleLine = o.rule
    ? `- @media ${q} rule: ${o.rule.selector} in ${o.rule.file}`
    : `- @media ${q} rule: none found (put it in the stylesheet that styles this element)`;
  const paras = prompt.split("\n\n").map((para) => {
    const lines = para.split("\n");
    if (!HEAD.test(lines[0]!.trim())) return para;
    let scoped = false;
    const out = lines.map((l) => {
      if (!RESTING.test(l.trim())) return l;
      scoped = true;
      return `- @media ${q} ${l.trim().slice(2)}`;
    });
    return scoped ? [...out, ruleLine].join("\n") : para;
  });
  return [
    scopeLead(o.changes, o.width),
    ...paras,
    `Lines starting with \`@media ${q}\` apply only at ${o.width}px wide and below: put those declarations inside a ` +
      `\`@media ${q}\` block in the stylesheet named on the \`@media … rule:\` line, for that selector (reuse an existing ` +
      "block for this breakpoint if the file has one), as var(--token) references. Do not change how wider screens render.",
  ].join("\n\n");
}
