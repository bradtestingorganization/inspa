/**
 * Token edit impact (#751): before Keep, what changing one token's value does. Pure.
 *
 * - Usage: the source lines that reference the token (`GET /api/tokens/usage`, #356), minus its
 *   definition, as "Used in N places across M files".
 * - Contrast (colour tokens only): every text/background pair of colour tokens (the #506 matrix,
 *   a token on itself excluded) whose WCAG AA normal-text grade flips once the edited value is
 *   substituted. Aliases follow the edit, so `--color-text: var(--color-ink)` moves with
 *   `--color-ink`.
 */
import { contrastMatrix, type MatrixCell, type MatrixTokenInput } from "./contrastMatrix.js";
import type { TokenRef } from "./tokenUsage.js";

export interface PairChange {
  fg: string;
  bg: string;
  /** Rounded to 2 decimals, as the matrix reports them. */
  before: number;
  after: number;
}

export interface ContrastImpact {
  /** Passed AA (4.5) before, fails after: worst first. */
  newlyFailing: PairChange[];
  /** Failed AA before, passes after: best first. */
  newlyPassing: PairChange[];
}

/** `tokens` with `name`'s value replaced by `value`. */
export function substitute<T extends MatrixTokenInput>(tokens: readonly T[], name: string, value: string): T[] {
  return tokens.map((t) => (t.name === name ? { ...t, value } : t));
}

function cellMap(cells: MatrixCell[][]): Map<string, MatrixCell> {
  const out = new Map<string, MatrixCell>();
  for (const row of cells) for (const c of row) if (c.fg !== c.bg) out.set(`${c.fg}|${c.bg}`, c);
  return out;
}

/**
 * The text/background pairs whose AA grade changes when `name` becomes `value`. Pairs that
 * can't be computed on either side (an unparseable new value) aren't reported.
 */
export function contrastImpact(tokens: readonly MatrixTokenInput[], name: string, value: string): ContrastImpact {
  const empty: ContrastImpact = { newlyFailing: [], newlyPassing: [] };
  const original = tokens.find((t) => t.name === name);
  if (!original || original.value.trim() === value.trim()) return empty;
  const before = cellMap(contrastMatrix(tokens).cells);
  const after = cellMap(contrastMatrix(substitute(tokens, name, value)).cells);
  const out: ContrastImpact = { newlyFailing: [], newlyPassing: [] };
  for (const [key, a] of after) {
    const b = before.get(key);
    if (!b || a.aa === b.aa) continue;
    (a.aa ? out.newlyPassing : out.newlyFailing).push({ fg: a.fg, bg: a.bg, before: b.ratio, after: a.ratio });
  }
  out.newlyFailing.sort((x, y) => x.after - y.after || x.fg.localeCompare(y.fg) || x.bg.localeCompare(y.bg));
  out.newlyPassing.sort((x, y) => y.after - x.after || x.fg.localeCompare(y.fg) || x.bg.localeCompare(y.bg));
  return out;
}

export interface UsageSummary {
  places: number;
  files: number;
  /** The server stopped early: the real numbers are at least these. */
  truncated: boolean;
}

/** The token's uses in code: reference lines (the definition excluded) and distinct files. */
export function usageSummary(refs: readonly TokenRef[], truncated = false): UsageSummary {
  const uses = refs.filter((r) => !r.definition);
  return { places: uses.length, files: new Set(uses.map((r) => r.file)).size, truncated };
}

/** `Used in 12 places across 4 files`, `Used in 1 place across 1 file`, `Not used in any file`. */
export function usageSummaryLabel(u: UsageSummary): string {
  if (u.places === 0) return u.truncated ? "Used in some places (search stopped early)" : "Not used in any file";
  const more = u.truncated ? "+" : "";
  const n = (k: number, one: string) => `${k}${more} ${k === 1 && !more ? one : `${one}s`}`;
  return `Used in ${n(u.places, "place")} across ${n(u.files, "file")}`;
}

/** The Keep button's label: "Keep anyway" when the edit makes a pair newly fail. */
export function keepLabel(impact: ContrastImpact | null): "Keep" | "Keep anyway" {
  return impact && impact.newlyFailing.length > 0 ? "Keep anyway" : "Keep";
}
