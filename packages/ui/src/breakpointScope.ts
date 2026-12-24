/** The breakpoints the project declares and the rule that styles the selection (`GET /api/breakpoints`, #395). */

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
