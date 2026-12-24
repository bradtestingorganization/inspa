/**
 * Short headlines for edit results (#334): a one-line, plain-language summary
 * ("Larger, bolder header with more spacing") shown first, with the agent's full,
 * technical summary behind "View more".
 */

/** Longest headline, in characters (an ellipsis is added when one is cut). */
export const MAX_HEADLINE = 90;

/** The first sentence (or line) of `text`, cut to `max` characters at a word boundary. */
export function headlineFrom(text: string, max = MAX_HEADLINE): string {
  const line =
    text
      .trim()
      .split(/\r?\n/)
      .find((l) => l.trim()) ?? "";
  // A sentence ends at ". ", "! " or "? " (not inside "e.g." or a file name like "a.tsx").
  const m = /^(.+?[.!?])(?=\s+[A-Z(]|$)/.exec(line.trim());
  let s = (m ? m[1]! : line).trim().replace(/[.]$/, "").replace(/\s+/g, " ");
  if (s.length > max) {
    const cut = s.slice(0, max - 1);
    const sp = cut.lastIndexOf(" ");
    s = `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:–-]+$/, "")}…`;
  }
  return s;
}

/**
 * Read an agent's final reply (#334). When it has a `Headline: <text>` line, that line
 * is the headline and the rest is the summary; otherwise the headline is the reply's
 * first sentence, truncated.
 */
export function splitHeadline(reply: string): { headline: string; summary: string } {
  const text = reply.trim();
  // Some models say something before the line ("All done."): what comes before it is no title, and stays out.
  const m = /^\**headline\**\s*:\s*\**[^\S\r\n]*(\S.*?)\s*\**[^\S\r\n]*(?:\r?\n|$)([\s\S]*)$/im.exec(text);
  if (m) {
    const headline = headlineFrom(m[1]!);
    const rest = m[2]!.trim();
    return { headline, summary: rest || headline };
  }
  return { headline: headlineFrom(text), summary: text };
}
