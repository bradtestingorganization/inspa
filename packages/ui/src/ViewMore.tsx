/** The one-line headline a result shows first (#334). */

/** Longest headline, in characters (core's `MAX_HEADLINE`). */
export const MAX_HEADLINE = 90;

/**
 * The line to show first: the agent's `headline` when it gave one, else the first
 * sentence of `summary`, cut to `max` characters at a word boundary.
 */
export function headlineOf(summary: string | undefined, headline?: string, max = MAX_HEADLINE): string {
  const text = (headline?.trim() || summary?.trim() || "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  const m = /^(.+?[.!?])(?=\s+[A-Z(]|$)/.exec(text.trim());
  let s = (m ? m[1]! : text).trim().replace(/[.]$/, "").replace(/\s+/g, " ");
  if (s.length > max) {
    const cut = s.slice(0, max - 1);
    const sp = cut.lastIndexOf(" ");
    s = `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:–-]+$/, "")}…`;
  }
  return s;
}
